import type { PlaybackState } from './sync.js';

/** Realtime protocol (WebSocket, JSON). Video bytes never travel over this channel. */

export interface PartyMemberView {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: 'host' | 'cohost' | 'member';
  ready: boolean;
  connected: boolean;
  /** Whether this member has an authorized, compatible source for the content. */
  hasSource: boolean | null;
}

export interface PartyVote {
  id: string;
  kind: 'seek' | 'skip_episode' | 'change_content' | 'pick_content';
  label: string;
  payload: Record<string, unknown>;
  options?: Array<{ id: string; label: string }>;
  votes: Record<string, string>; // userId -> option id ('yes' for binary)
  needed: number;
  expiresAt: number;
}

export interface PartyView {
  id: string;
  code: string;
  name: string;
  type: string;
  visibility: 'friends' | 'invite_only' | 'private';
  mode: 'host' | 'democracy';
  memberControl: boolean;
  status: 'scheduled' | 'lobby' | 'countdown' | 'playing' | 'ended';
  titleId: string | null;
  season: number | null;
  episode: number | null;
  matchId: string | null;
  scheduledAt: string | null;
  countdownEndsAt: number | null;
  maxParticipants: number;
  chatEnabled: boolean;
  hostId: string;
  members: PartyMemberView[];
  playback: PlaybackState;
  votes: PartyVote[];
}

export type ClientMessage =
  | { t: 'auth'; token: string }
  | { t: 'ping'; id: number; c: number }
  | { t: 'party.join'; partyId: string }
  | { t: 'party.leave'; partyId: string }
  | { t: 'party.control'; partyId: string; kind: 'play' | 'pause' | 'seek' | 'rate'; position?: number; rate?: number; seq?: number }
  | { t: 'party.ready'; partyId: string; ready: boolean }
  | { t: 'party.readycheck'; partyId: string }
  | { t: 'party.countdown'; partyId: string; seconds: number }
  | { t: 'party.reaction'; partyId: string; emoji: string }
  | { t: 'party.chat'; partyId: string; text: string }
  | { t: 'party.vote.start'; partyId: string; kind: PartyVote['kind']; payload: Record<string, unknown>; options?: Array<{ id: string; label: string }> }
  | { t: 'party.vote.cast'; partyId: string; voteId: string; option: string }
  | { t: 'party.transfer'; partyId: string; userId: string }
  | { t: 'party.kick'; partyId: string; userId: string }
  | { t: 'party.role'; partyId: string; userId: string; role: 'cohost' | 'member' }
  | { t: 'party.content'; partyId: string; titleId: string; season?: number | null; episode?: number | null }
  | { t: 'party.source'; partyId: string; hasSource: boolean }
  | { t: 'party.end'; partyId: string };

export type ServerMessage =
  | { t: 'hello'; userId: string; serverTime: number }
  | { t: 'pong'; id: number; c: number; s: number }
  | { t: 'error'; code: string; message?: string; ref?: string }
  | { t: 'party.state'; party: PartyView; serverTime: number }
  | { t: 'party.playback'; partyId: string; playback: PlaybackState; by: string; serverTime: number }
  | { t: 'party.reaction'; partyId: string; userId: string; emoji: string; at: number }
  | { t: 'party.chat'; partyId: string; userId: string; name: string; text: string; at: number; id: string }
  | { t: 'party.readycheck'; partyId: string; by: string }
  | { t: 'party.ended'; partyId: string }
  | { t: 'party.kicked'; partyId: string }
  | { t: 'notification'; notification: { id: string; title: string; body: string; category: string; link?: string | null; createdAt: string } };

export const ALLOWED_REACTIONS = ['😂', '😮', '😱', '❤️', '🔥', '👏', '😢', '⚽', '🍿', '👀'] as const;
