import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  ALLOWED_REACTIONS,
  applyControl,
  createPartySchema,
  initialState,
  voteThreshold,
  type NotificationEvent,
  type PartyMemberView,
  type PartyView,
  type PartyVote,
  type PlaybackState,
  can,
} from '@nexus/shared';
import type { DB } from '../db/client.js';
import * as s from '../db/schema.js';
import { shortCode } from '../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { RealtimeHub, Socket } from '../realtime/hub.js';
import { avatarUrl } from './users.js';

type PartyRow = typeof s.parties.$inferSelect;

interface Live {
  ready: Set<string>;
  votes: Map<string, PartyVote>;
  sources: Map<string, boolean>;
  countdownEndsAt: number | null;
  countdownTimer?: NodeJS.Timeout;
  rate: Map<string, number[]>;
}

export interface PartyHooks {
  emit(e: NotificationEvent): Promise<void>;
  onEnded?(party: PartyRow): Promise<void>;
  onCreated?(party: PartyRow, opts: { createVoiceChannel: boolean }): Promise<void>;
}

const VOTE_TTL_MS = 60_000;

export class PartyService {
  private live = new Map<string, Live>();
  private hooks: PartyHooks = { emit: async () => undefined };
  /** Under heavy load, new parties are refused before existing ones degrade. */
  maxActiveParties = 50;

  constructor(private readonly db: DB, private readonly hub: RealtimeHub, private readonly now: () => number = Date.now) {}

  setHooks(h: PartyHooks) {
    this.hooks = h;
  }

  private liveOf(id: string): Live {
    let l = this.live.get(id);
    if (!l) this.live.set(id, (l = { ready: new Set(), votes: new Map(), sources: new Map(), countdownEndsAt: null, rate: new Map() }));
    return l;
  }

  async get(id: string): Promise<PartyRow> {
    const p = await this.db.query.parties.findFirst({ where: eq(s.parties.id, id) });
    if (!p) throw notFound('party');
    return p;
  }

  async byCode(code: string) {
    return this.db.query.parties.findFirst({ where: eq(s.parties.code, code.toUpperCase()) });
  }

  private async memberRow(partyId: string, userId: string) {
    return this.db.query.partyMembers.findFirst({ where: and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, userId)) });
  }

  async create(hostId: string, input: unknown, snapshot?: { title?: string; poster?: string | null; matchLabel?: string } | null): Promise<PartyRow> {
    const parsed = createPartySchema.safeParse(input);
    if (!parsed.success) throw badRequest('invalid party', parsed.error.issues);
    const data = parsed.data;
    const active = await this.db.select({ c: sql<number>`count(*)::int` }).from(s.parties).where(ne(s.parties.status, 'ended'));
    if ((active[0]?.c ?? 0) >= this.maxActiveParties) throw forbidden('too many active parties right now — try again shortly');
    const scheduled = data.scheduledAt && new Date(data.scheduledAt).getTime() > this.now() + 60_000;
    let code = shortCode(6);
    for (let i = 0; i < 5 && (await this.byCode(code)); i++) code = shortCode(6);
    const [party] = await this.db
      .insert(s.parties)
      .values({
        code,
        name: data.name,
        hostId,
        type: data.type,
        visibility: data.visibility,
        mode: data.mode,
        memberControl: data.memberControl,
        titleId: data.titleId,
        season: data.season ?? null,
        episode: data.episode ?? null,
        matchId: data.matchId ?? null,
        scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
        status: scheduled ? 'scheduled' : 'lobby',
        maxParticipants: data.maxParticipants,
        chatEnabled: data.chatEnabled,
        playback: initialState(this.now()),
        guildId: data.guildId ?? null,
        snapshot: snapshot ?? null,
      })
      .returning();
    await this.db.insert(s.partyMembers).values({ partyId: party!.id, userId: hostId, role: 'host', joinedAt: new Date() });
    const invitees = data.invite.filter((u) => u !== hostId);
    if (invitees.length) {
      await this.db.insert(s.partyMembers).values(invitees.map((userId) => ({ partyId: party!.id, userId, role: 'member' as const, invited: true }))).onConflictDoNothing();
    }
    await this.announce(party!, invitees);
    await this.hooks.onCreated?.(party!, { createVoiceChannel: data.createVoiceChannel });
    return party!;
  }

  private label(p: PartyRow) {
    const snap = (p.snapshot ?? {}) as { title?: string; matchLabel?: string };
    return snap.title ?? snap.matchLabel ?? p.name;
  }

  private async announce(p: PartyRow, invitees: string[]) {
    const label = this.label(p);
    const link = `/party/${p.id}`;
    const at = new Date(this.now()).toISOString();
    if (invitees.length) {
      await this.hooks.emit({
        type: 'social.party_invite',
        dedupeKey: `party:${p.id}:invite:${invitees.sort().join(',').slice(0, 300)}`,
        occurredAt: at,
        title: { ar: `🎟️ دعوة لمشاهدة «${label}»`, en: `🎟️ Invite: “${label}”` },
        body: { ar: `جلسة ${p.name} — الكود ${p.code}`, en: `${p.name} — code ${p.code}` },
        audience: invitees,
        subjects: { partyId: p.id, actorUserId: p.hostId, titleId: p.titleId ?? undefined },
        link,
        priority: 'high',
      });
    }
    if (p.status === 'scheduled' || p.visibility !== 'friends') return;
    await this.startedEvents(p);
  }

  private async startedEvents(p: PartyRow) {
    const label = this.label(p);
    const link = `/party/${p.id}`;
    const at = new Date(this.now()).toISOString();
    const subjects = { partyId: p.id, actorUserId: p.hostId, titleId: p.titleId ?? undefined };
    const restrict = p.visibility === 'friends' ? undefined : (await this.db.select({ userId: s.partyMembers.userId }).from(s.partyMembers).where(eq(s.partyMembers.partyId, p.id))).map((r) => r.userId);
    await this.hooks.emit({ type: 'social.friend_party_started', dedupeKey: `party:${p.id}:started`, occurredAt: at, title: { ar: `🍿 بدأت جلسة: ${p.name}`, en: `🍿 Party started: ${p.name}` }, body: { ar: label, en: label }, subjects, link, audience: restrict });
    if (p.titleId) {
      await this.hooks.emit({ type: 'social.interested_title_started', dedupeKey: `party:${p.id}:title`, occurredAt: at, title: { ar: `🎬 بدأ عرض «${label}»`, en: `🎬 “${label}” is starting` }, body: { ar: `في جلسة ${p.name}`, en: `in ${p.name}` }, subjects, link, audience: restrict });
    }
    if (p.matchId) {
      const m = await this.db.query.matches.findFirst({ where: eq(s.matches.id, p.matchId) });
      await this.hooks.emit({ type: 'social.team_party_started', dedupeKey: `party:${p.id}:team`, occurredAt: at, title: { ar: `⚽ جلسة لمباراة ${label}`, en: `⚽ Watch party: ${label}` }, body: { ar: p.name, en: p.name }, subjects: { ...subjects, teamIds: m ? [m.homeId, m.awayId] : [], competitionId: m?.competitionId, matchId: p.matchId }, link, audience: restrict });
    }
    if (p.type === 'movie_night' || p.type === 'scheduled') {
      await this.hooks.emit({ type: 'social.cinema_night_started', dedupeKey: `party:${p.id}:night`, occurredAt: at, title: { ar: `🎥 بدأت ليلة السينما!`, en: `🎥 Movie night has started!` }, body: { ar: label, en: label }, subjects, link, audience: restrict });
    }
  }

  /** Called by the scheduler for scheduled sessions. */
  async activateScheduled(now = this.now()) {
    const due = await this.db.select().from(s.parties).where(and(eq(s.parties.status, 'scheduled'), sql`${s.parties.scheduledAt} <= ${new Date(now)}`));
    for (const p of due) {
      const [up] = await this.db.update(s.parties).set({ status: 'lobby' }).where(and(eq(s.parties.id, p.id), eq(s.parties.status, 'scheduled'))).returning();
      if (up) await this.startedEvents(up);
    }
    // 30-minute reminders for scheduled movie nights
    const soon = await this.db
      .select()
      .from(s.parties)
      .where(and(eq(s.parties.status, 'scheduled'), sql`${s.parties.scheduledAt} <= ${new Date(now + 30 * 60_000)}`, sql`${s.parties.scheduledAt} > ${new Date(now + 25 * 60_000)}`));
    for (const p of soon) {
      const members = p.visibility === 'friends' ? undefined : (await this.db.select({ userId: s.partyMembers.userId }).from(s.partyMembers).where(eq(s.partyMembers.partyId, p.id))).map((r) => r.userId);
      await this.hooks.emit({
        type: 'cinema.movie_night_reminder',
        dedupeKey: `party:${p.id}:reminder30`,
        occurredAt: new Date(now).toISOString(),
        title: { ar: `⏰ ليلة السينما بعد 30 دقيقة`, en: `⏰ Movie night in 30 minutes` },
        body: { ar: `${p.name} — ${this.label(p)}`, en: `${p.name} — ${this.label(p)}` },
        audience: members,
        subjects: { partyId: p.id, actorUserId: p.hostId },
        link: `/party/${p.id}`,
        expiresAt: p.scheduledAt!.toISOString(),
      });
    }
    return due.length;
  }

  /** Parties visible to a user (never leaks private sessions). */
  async listFor(userId: string) {
    const mine = this.db.select({ partyId: s.partyMembers.partyId }).from(s.partyMembers).where(and(eq(s.partyMembers.userId, userId), eq(s.partyMembers.banned, false)));
    const rows = await this.db
      .select({ party: s.parties, host: { displayName: s.users.displayName, discordId: s.users.discordId, avatar: s.users.avatar } })
      .from(s.parties)
      .innerJoin(s.users, eq(s.users.id, s.parties.hostId))
      .where(and(ne(s.parties.status, 'ended'), or(ne(s.parties.visibility, 'private'), inArray(s.parties.id, mine))))
      .orderBy(desc(s.parties.createdAt))
      .limit(50);
    return Promise.all(
      rows.map(async (r) => {
        const member = await this.memberRow(r.party.id, userId);
        return {
          id: r.party.id,
          code: r.party.code,
          name: r.party.name,
          type: r.party.type,
          visibility: r.party.visibility,
          status: r.party.status,
          titleId: r.party.titleId,
          matchId: r.party.matchId,
          scheduledAt: r.party.scheduledAt,
          snapshot: r.party.snapshot,
          host: { displayName: r.host.displayName, avatarUrl: avatarUrl(r.host) },
          participants: this.hub.partyConnected(r.party.id).length,
          maxParticipants: r.party.maxParticipants,
          canJoin: r.party.visibility === 'friends' || (!!member && !member.banned),
          invited: !!member?.invited,
        };
      }),
    );
  }

  async canJoin(p: PartyRow, userId: string): Promise<{ ok: boolean; reason?: string }> {
    if (p.status === 'ended') return { ok: false, reason: 'ended' };
    const m = await this.memberRow(p.id, userId);
    if (m?.banned) return { ok: false, reason: 'banned' };
    if (p.visibility !== 'friends' && !m) return { ok: false, reason: 'invite_required' };
    const connected = this.hub.partyConnected(p.id);
    if (!connected.includes(userId) && connected.length >= p.maxParticipants) return { ok: false, reason: 'full' };
    return { ok: true };
  }

  async view(p: PartyRow): Promise<PartyView> {
    const l = this.liveOf(p.id);
    const rows = await this.db
      .select({ m: s.partyMembers, u: { id: s.users.id, displayName: s.users.displayName, discordId: s.users.discordId, avatar: s.users.avatar } })
      .from(s.partyMembers)
      .innerJoin(s.users, eq(s.users.id, s.partyMembers.userId))
      .where(and(eq(s.partyMembers.partyId, p.id), eq(s.partyMembers.banned, false)));
    const connected = new Set(this.hub.partyConnected(p.id));
    const members: PartyMemberView[] = rows
      .filter((r) => connected.has(r.u.id) || r.m.role === 'host' || (r.m.joinedAt && !r.m.leftAt))
      .map((r) => ({
        userId: r.u.id,
        displayName: r.u.displayName,
        avatarUrl: avatarUrl(r.u),
        role: r.m.role,
        ready: l.ready.has(r.u.id),
        connected: connected.has(r.u.id),
        hasSource: l.sources.has(r.u.id) ? l.sources.get(r.u.id)! : null,
      }));
    for (const [id, v] of l.votes) if (v.expiresAt < this.now()) l.votes.delete(id);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      type: p.type,
      visibility: p.visibility,
      mode: p.mode,
      memberControl: p.memberControl,
      status: p.status,
      titleId: p.titleId,
      season: p.season,
      episode: p.episode,
      matchId: p.matchId,
      scheduledAt: p.scheduledAt?.toISOString() ?? null,
      countdownEndsAt: l.countdownEndsAt,
      maxParticipants: p.maxParticipants,
      chatEnabled: p.chatEnabled,
      hostId: p.hostId,
      members,
      playback: p.playback,
      votes: [...l.votes.values()],
    };
  }

  async broadcastState(partyId: string) {
    const p = await this.get(partyId);
    this.hub.broadcastParty(partyId, { t: 'party.state', party: await this.view(p), serverTime: this.now() });
  }

  // ---------- realtime actions ----------

  async join(partyId: string, userId: string, sock: Socket) {
    const p = await this.get(partyId);
    const check = await this.canJoin(p, userId);
    if (!check.ok) throw forbidden(check.reason);
    const before = this.hub.partyConnected(partyId).length;
    await this.db
      .insert(s.partyMembers)
      .values({ partyId, userId, role: p.hostId === userId ? 'host' : 'member', joinedAt: new Date() })
      .onConflictDoUpdate({ target: [s.partyMembers.partyId, s.partyMembers.userId], set: { joinedAt: new Date(), leftAt: null } });
    this.hub.joinParty(partyId, userId, sock);
    await this.broadcastState(partyId);
    const after = this.hub.partyConnected(partyId).length;
    if (after > before && after >= 2) {
      const audience = p.visibility === 'friends' ? undefined : (await this.db.select({ userId: s.partyMembers.userId }).from(s.partyMembers).where(eq(s.partyMembers.partyId, p.id))).map((r) => r.userId);
      const members = this.hub.partyConnected(partyId);
      await this.hooks.emit({
        type: 'social.friends_gathered',
        dedupeKey: `party:${partyId}:gathered:${after}`,
        occurredAt: new Date(this.now()).toISOString(),
        title: { ar: `👥 ${after} من الأصدقاء يشاهدون الآن`, en: `👥 ${after} friends are watching now` },
        body: { ar: `${p.name} — ${this.label(p)}`, en: `${p.name} — ${this.label(p)}` },
        audience,
        subjects: { partyId, count: after, friendIds: members, titleId: p.titleId ?? undefined },
        link: `/party/${partyId}`,
      });
      if (after === p.maxParticipants) {
        await this.hooks.emit({
          type: 'social.party_threshold',
          dedupeKey: `party:${partyId}:full`,
          occurredAt: new Date(this.now()).toISOString(),
          title: { ar: `✅ اكتمل العدد في ${p.name}`, en: `✅ ${p.name} is full` },
          body: { ar: `${after}/${p.maxParticipants}`, en: `${after}/${p.maxParticipants}` },
          audience: members,
          subjects: { partyId, count: after },
          link: `/party/${partyId}`,
        });
      }
    }
  }

  async leave(partyId: string, userId: string, sock?: Socket) {
    this.hub.leaveParty(partyId, userId, sock);
    if (!this.hub.isConnected(partyId, userId)) {
      await this.db.update(s.partyMembers).set({ leftAt: new Date() }).where(and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, userId)));
      this.liveOf(partyId).ready.delete(userId);
    }
    await this.broadcastState(partyId).catch(() => undefined);
  }

  private async role(p: PartyRow, userId: string) {
    if (p.hostId === userId) return 'host';
    return (await this.memberRow(p.id, userId))?.role ?? null;
  }

  /** Platform moderators (party.moderate) may kick members or end any party, e.g. to stop abuse. */
  private async isPlatformModerator(userId: string) {
    const u = await this.db.query.users.findFirst({ where: eq(s.users.id, userId), columns: { role: true, status: true } });
    return !!u && u.status === 'active' && can(u.role, 'party.moderate');
  }

  private assertConnected(p: PartyRow, userId: string) {
    if (!this.hub.isConnected(p.id, userId)) throw forbidden('join the party first');
  }

  private rateLimited(partyId: string, userId: string, max: number, windowMs: number) {
    const l = this.liveOf(partyId);
    const now = this.now();
    const arr = (l.rate.get(userId) ?? []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return true;
    arr.push(now);
    l.rate.set(userId, arr);
    return false;
  }

  private async setPlayback(p: PartyRow, playback: PlaybackState, by: string, status?: PartyRow['status']) {
    await this.db.update(s.parties).set({ playback, ...(status ? { status } : {}) }).where(eq(s.parties.id, p.id));
    this.hub.broadcastParty(p.id, { t: 'party.playback', partyId: p.id, playback, by, serverTime: this.now() });
  }

  async control(partyId: string, userId: string, action: { kind: 'play' | 'pause' | 'seek' | 'rate'; position?: number; rate?: number }) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    if (this.rateLimited(partyId, `${userId}:ctl`, 10, 5000)) throw forbidden('slow down');
    const role = await this.role(p, userId);
    const privileged = role === 'host' || role === 'cohost';
    if (!privileged) {
      if (p.mode === 'host' && !p.memberControl) throw forbidden('only the host controls playback');
      if (p.mode === 'democracy' && (action.kind === 'seek' || action.kind === 'rate')) {
        await this.startVote(partyId, userId, 'seek', { position: action.position ?? 0, kind: action.kind, rate: action.rate });
        return;
      }
    }
    const next = applyControl(p.playback, action, this.now());
    const status = action.kind === 'play' ? 'playing' : p.status === 'countdown' ? 'lobby' : undefined;
    await this.setPlayback(p, next, userId, status);
  }

  async setReady(partyId: string, userId: string, ready: boolean) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    const l = this.liveOf(partyId);
    if (ready) l.ready.add(userId);
    else l.ready.delete(userId);
    await this.broadcastState(partyId);
  }

  async readyCheck(partyId: string, userId: string) {
    const p = await this.get(partyId);
    const role = await this.role(p, userId);
    if (role !== 'host' && role !== 'cohost') throw forbidden('host only');
    this.liveOf(partyId).ready.clear();
    this.hub.broadcastParty(partyId, { t: 'party.readycheck', partyId, by: userId });
    await this.broadcastState(partyId);
  }

  async countdown(partyId: string, userId: string, seconds: number) {
    const p = await this.get(partyId);
    const role = await this.role(p, userId);
    if (role !== 'host' && role !== 'cohost') throw forbidden('host only');
    const secs = Math.min(Math.max(Math.round(seconds), 3), 30);
    const l = this.liveOf(partyId);
    clearTimeout(l.countdownTimer);
    l.countdownEndsAt = this.now() + secs * 1000;
    await this.db.update(s.parties).set({ status: 'countdown' }).where(eq(s.parties.id, partyId));
    await this.broadcastState(partyId);
    l.countdownTimer = setTimeout(() => {
      void (async () => {
        l.countdownEndsAt = null;
        const fresh = await this.get(partyId);
        if (fresh.status !== 'countdown') return;
        const next = applyControl(fresh.playback, { kind: 'play' }, this.now());
        await this.setPlayback(fresh, next, userId, 'playing');
        await this.broadcastState(partyId);
      })().catch(() => undefined);
    }, secs * 1000);
    l.countdownTimer.unref?.();
  }

  async reaction(partyId: string, userId: string, emoji: string) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    if (!(ALLOWED_REACTIONS as readonly string[]).includes(emoji)) throw badRequest('unsupported reaction');
    if (this.rateLimited(partyId, `${userId}:react`, 6, 3000)) return;
    this.hub.broadcastParty(partyId, { t: 'party.reaction', partyId, userId, emoji, at: this.now() });
  }

  async chat(partyId: string, userId: string, text: string, displayName: string) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    if (!p.chatEnabled) throw forbidden('chat disabled');
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
    if (!clean) return;
    if (this.rateLimited(partyId, `${userId}:chat`, 5, 5000)) throw forbidden('slow down');
    // Chat is ephemeral: relayed live, never stored.
    this.hub.broadcastParty(partyId, { t: 'party.chat', partyId, userId, name: displayName, text: clean, at: this.now(), id: randomUUID() });
  }

  async setSource(partyId: string, userId: string, has: boolean) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    this.liveOf(partyId).sources.set(userId, has);
    await this.broadcastState(partyId);
  }

  // ---------- votes (Democracy Mode, content polls, skip) ----------

  async startVote(partyId: string, userId: string, kind: PartyVote['kind'], payload: Record<string, unknown>, options?: Array<{ id: string; label: string }>) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    const l = this.liveOf(partyId);
    if ([...l.votes.values()].some((v) => v.kind === kind && v.expiresAt > this.now())) throw forbidden('a vote of this kind is already running');
    if (l.votes.size >= 3) throw forbidden('too many open votes');
    const participants = this.hub.partyConnected(partyId).length;
    const id = randomUUID();
    const labels: Record<PartyVote['kind'], string> = { seek: 'seek', skip_episode: 'skip_episode', change_content: 'change_content', pick_content: 'pick_content' };
    const vote: PartyVote = {
      id,
      kind,
      label: labels[kind],
      payload,
      options: kind === 'pick_content' ? (options ?? []).slice(0, 6).map((o) => ({ id: String(o.id).slice(0, 120), label: String(o.label).slice(0, 80) })) : undefined,
      votes: { [userId]: kind === 'pick_content' ? String(options?.[0]?.id ?? 'yes') : 'yes' },
      needed: voteThreshold(participants),
      expiresAt: this.now() + VOTE_TTL_MS,
    };
    l.votes.set(id, vote);
    await this.resolveVote(p, vote);
    await this.broadcastState(partyId);
    return vote;
  }

  async castVote(partyId: string, userId: string, voteId: string, option: string) {
    const p = await this.get(partyId);
    this.assertConnected(p, userId);
    const vote = this.liveOf(partyId).votes.get(voteId);
    if (!vote || vote.expiresAt < this.now()) throw notFound('vote');
    if (vote.options && !vote.options.some((o) => o.id === option)) throw badRequest('invalid option');
    vote.votes[userId] = vote.options ? option : option === 'no' ? 'no' : 'yes';
    vote.needed = voteThreshold(this.hub.partyConnected(partyId).length);
    await this.resolveVote(p, vote);
    await this.broadcastState(partyId);
  }

  private async resolveVote(p: PartyRow, vote: PartyVote) {
    const tally = new Map<string, number>();
    for (const v of Object.values(vote.votes)) tally.set(v, (tally.get(v) ?? 0) + 1);
    const [winner, n] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
    if (n < vote.needed || winner === 'no') return;
    this.liveOf(p.id).votes.delete(vote.id);
    if (vote.kind === 'seek') {
      const kind = (vote.payload.kind as 'seek' | 'rate') ?? 'seek';
      const next = applyControl(p.playback, { kind, position: Number(vote.payload.position) || 0, rate: Number(vote.payload.rate) || 1 }, this.now());
      await this.setPlayback(p, next, 'vote');
    } else if (vote.kind === 'skip_episode') {
      await this.changeContent(p, p.titleId, p.season, (p.episode ?? 0) + 1);
    } else if (vote.kind === 'change_content' || vote.kind === 'pick_content') {
      const titleId = vote.kind === 'pick_content' ? winner : String(vote.payload.titleId ?? '');
      if (titleId) await this.changeContent(p, titleId, (vote.payload.season as number) ?? null, (vote.payload.episode as number) ?? null);
    }
  }

  private async changeContent(p: PartyRow, titleId: string | null, season: number | null, episode: number | null) {
    const playback = initialState(this.now());
    await this.db.update(s.parties).set({ titleId, season, episode, playback, status: 'lobby' }).where(eq(s.parties.id, p.id));
    const l = this.liveOf(p.id);
    l.sources.clear();
    l.ready.clear();
    this.hub.broadcastParty(p.id, { t: 'party.playback', partyId: p.id, playback, by: 'system', serverTime: this.now() });
  }

  async setContent(partyId: string, userId: string, titleId: string, season: number | null, episode: number | null) {
    const p = await this.get(partyId);
    const role = await this.role(p, userId);
    if (role !== 'host' && role !== 'cohost') {
      if (p.mode === 'democracy') {
        await this.startVote(partyId, userId, 'change_content', { titleId, season, episode });
        return;
      }
      throw forbidden('host only');
    }
    await this.changeContent(p, titleId, season, episode);
    await this.broadcastState(partyId);
  }

  async transferHost(partyId: string, userId: string, toUserId: string) {
    const p = await this.get(partyId);
    if (p.hostId !== userId) throw forbidden('host only');
    if (!this.hub.isConnected(partyId, toUserId)) throw badRequest('new host must be connected');
    await this.db.transaction(async (tx) => {
      await tx.update(s.parties).set({ hostId: toUserId }).where(eq(s.parties.id, partyId));
      await tx.update(s.partyMembers).set({ role: 'member' }).where(and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, userId)));
      await tx.update(s.partyMembers).set({ role: 'host' }).where(and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, toUserId)));
    });
    await this.broadcastState(partyId);
  }

  /** Host promotes a member to co-host (can control playback, ready checks, kick members) or demotes them. */
  async setRole(partyId: string, userId: string, target: string, role: 'cohost' | 'member') {
    const p = await this.get(partyId);
    if (p.hostId !== userId) throw forbidden('host only');
    if (target === p.hostId) throw badRequest('the host keeps the host role; use transfer');
    const res = await this.db
      .update(s.partyMembers)
      .set({ role })
      .where(and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, target), eq(s.partyMembers.banned, false)))
      .returning({ userId: s.partyMembers.userId });
    if (!res.length) throw badRequest('not a member of this party');
    await this.broadcastState(partyId);
  }

  async kick(partyId: string, userId: string, target: string) {
    const p = await this.get(partyId);
    const role = await this.role(p, userId);
    const moderator = role !== 'host' && role !== 'cohost' && (await this.isPlatformModerator(userId));
    if (role !== 'host' && role !== 'cohost' && !moderator) throw forbidden('host only');
    if (target === p.hostId) throw forbidden('cannot kick the host');
    if (role === 'cohost' && (await this.role(p, target)) === 'cohost') throw forbidden('only the host can remove a co-host');
    await this.db.update(s.partyMembers).set({ banned: true, leftAt: new Date() }).where(and(eq(s.partyMembers.partyId, partyId), eq(s.partyMembers.userId, target)));
    this.hub.kickFromParty(partyId, target);
    await this.broadcastState(partyId);
  }

  async invite(partyId: string, userId: string, invitees: string[]) {
    const p = await this.get(partyId);
    const role = await this.role(p, userId);
    if (!role) throw forbidden('members only');
    if (p.visibility === 'private' && role !== 'host' && role !== 'cohost') throw forbidden('host only');
    const valid = (await this.db.select({ id: s.users.id }).from(s.users).where(and(inArray(s.users.id, invitees.slice(0, 50)), eq(s.users.status, 'active')))).map((u) => u.id);
    if (!valid.length) return 0;
    await this.db.insert(s.partyMembers).values(valid.map((uid) => ({ partyId, userId: uid, invited: true }))).onConflictDoNothing();
    await this.hooks.emit({
      type: 'social.party_invite',
      dedupeKey: `party:${partyId}:invite:${userId}:${valid.sort().join(',').slice(0, 300)}`,
      occurredAt: new Date(this.now()).toISOString(),
      title: { ar: `🎟️ دعوة لمشاهدة «${this.label(p)}»`, en: `🎟️ Invite: “${this.label(p)}”` },
      body: { ar: `جلسة ${p.name} — الكود ${p.code}`, en: `${p.name} — code ${p.code}` },
      audience: valid,
      subjects: { partyId, actorUserId: userId },
      link: `/party/${partyId}`,
      priority: 'high',
    });
    return valid.length;
  }

  async end(partyId: string, userId: string | null) {
    const p = await this.get(partyId);
    if (userId && p.hostId !== userId && !(await this.isPlatformModerator(userId))) throw forbidden('host only');
    await this.db.update(s.parties).set({ status: 'ended', endedAt: new Date() }).where(eq(s.parties.id, partyId));
    const l = this.live.get(partyId);
    clearTimeout(l?.countdownTimer);
    this.live.delete(partyId);
    this.hub.broadcastParty(partyId, { t: 'party.ended', partyId });
    for (const uid of this.hub.partyConnected(partyId)) this.hub.leaveParty(partyId, uid);
    await this.hooks.onEnded?.(p);
  }

  /** Close abandoned lobbies (no one connected for 6h) to free resources. */
  async sweepAbandoned(now = this.now()) {
    const stale = await this.db
      .select()
      .from(s.parties)
      .where(and(inArray(s.parties.status, ['lobby', 'playing', 'countdown']), // Age is measured from when the party was due to start, so a party scheduled far ahead isn't swept right after it opens.
        sql`coalesce(${s.parties.scheduledAt}, ${s.parties.createdAt}) < ${new Date(now - 6 * 3600_000)}`, isNull(s.parties.endedAt)));
    let n = 0;
    for (const p of stale) {
      if (this.hub.partyConnected(p.id).length === 0) {
        await this.end(p.id, null);
        n++;
      }
    }
    return n;
  }

  /** Friends watching now (respecting each member's privacy settings). */
  async friendsWatching(viewerId: string, privacy: (uid: string) => Promise<{ showActivity: boolean; hideCurrentlyWatching: boolean }>) {
    const active = await this.db.select().from(s.parties).where(and(inArray(s.parties.status, ['lobby', 'playing', 'countdown']), ne(s.parties.visibility, 'private')));
    const out: Array<{ userId: string; displayName: string; avatarUrl: string | null; partyId: string; partyName: string; label: string | null }> = [];
    for (const p of active) {
      for (const uid of this.hub.partyConnected(p.id)) {
        if (uid === viewerId) continue;
        const pr = await privacy(uid);
        if (!pr.showActivity) continue;
        const u = await this.db.query.users.findFirst({ where: eq(s.users.id, uid) });
        if (!u) continue;
        out.push({ userId: uid, displayName: u.displayName, avatarUrl: avatarUrl(u), partyId: p.id, partyName: p.name, label: pr.hideCurrentlyWatching ? null : this.label(p) });
      }
    }
    return out;
  }
}
