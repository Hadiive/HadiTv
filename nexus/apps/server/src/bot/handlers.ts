import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  Events,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Interaction,
  type InteractionReplyOptions,
  type ModalSubmitInteraction,
  type AnySelectMenuInteraction,
  type VoiceState,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import { EVENT_TYPES, can, localDate, type Match, type Preferences } from '@nexus/shared';
import type { Ctx } from '../context.js';
import * as s from '../db/schema.js';
import { redactMatch, spoilerFor } from '../services/football.js';
import type { UserRow } from '../services/users.js';
import { COLORS } from './bridge.js';

type L = 'ar' | 'en';
const t = (l: L, ar: string, en: string) => (l === 'ar' ? ar : en);

/** Pure view helpers — unit tested without Discord. */
export function matchLine(m: Match, prefs: Preferences, locale: L): string {
  const shown = spoilerFor(prefs, m.id) ? redactMatch(m) : m;
  const time = new Date(m.kickoff).toLocaleTimeString(locale === 'ar' ? 'ar-SA' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone: prefs.timezone });
  const score = shown.score && shown.score.home != null ? `**${shown.score.home} - ${shown.score.away}**` : spoilerFor(prefs, m.id) && m.status !== 'scheduled' ? '🙈' : time;
  const live = m.status === 'live' ? ` 🔴 ${m.minute ?? ''}'` : m.status === 'half_time' ? ` ⏸ ${t(locale, 'استراحة', 'HT')}` : m.status === 'postponed' ? ` ⚠️ ${t(locale, 'مؤجلة', 'Postponed')}` : '';
  return `${m.home.name} ${score} ${m.away.name}${live}${m.demo ? ' · 🧪' : ''}`;
}

export function onboardingPanel(locale: L, publicUrl: string): InteractionReplyOptions {
  const embed = new EmbedBuilder()
    .setColor(COLORS.brand)
    .setTitle(t(locale, 'مرحبًا بك في NEXUS+ ✨', 'Welcome to NEXUS+ ✨'))
    .setDescription(t(locale, 'خصص تجربتك واختر التنبيهات التي ترغب في استقبالها.\nكل إعداداتك شخصية ومرتبطة بحسابك، وتظهر في الموقع والبوت.', 'Personalise your experience and pick the alerts you want.\nYour settings are personal and sync between the web app and the bot.'));
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('nx:notif').setLabel(t(locale, 'إعداد الإشعارات', 'Notifications')).setEmoji('🔔').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('nx:teams').setLabel(t(locale, 'اختيار الفرق المفضلة', 'Favorite teams')).setEmoji('⚽').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('nx:series').setLabel(t(locale, 'متابعة المسلسلات', 'Follow series')).setEmoji('📺').setStyle(ButtonStyle.Secondary),
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setLabel(t(locale, 'فتح المنصة', 'Open NEXUS+')).setEmoji('🎬').setStyle(ButtonStyle.Link).setURL(publicUrl),
    new ButtonBuilder().setCustomId('nx:privacy').setLabel(t(locale, 'إعدادات الخصوصية', 'Privacy')).setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row1, row2], flags: MessageFlags.Ephemeral };
}

export function registerHandlers(client: Client, ctx: Ctx) {
  const url = (p = '/') => new URL(p, ctx.cfg.PUBLIC_URL).toString();
  const linkRow = (...links: Array<[string, string]>) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(links.slice(0, 5).map(([label, p]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url(p))));

  async function account(i: Interaction): Promise<{ user: UserRow; prefs: Preferences; locale: L } | null> {
    const u = i.user;
    // Don't create accounts for every Discord user who happens to click a command:
    // unknown users who aren't allowed in are told how to get access, and nothing is stored.
    const known = await ctx.users.byDiscordId(u.id);
    if (!known && !(await ctx.users.wouldAdmit(u.id))) {
      const lang: L = i.locale?.startsWith('en') ? 'en' : 'ar';
      if (i.isRepliable()) {
        await i.reply({
          content: t(lang, `🔒 NEXUS+ منصة خاصة. اطلب من المسؤول إضافتك (معرّفك: \`${u.id}\`) أو رابط دعوة، ثم سجّل الدخول من ${ctx.cfg.PUBLIC_URL}`, `🔒 NEXUS+ is private. Ask an admin to add you (your ID: \`${u.id}\`) or for an invite link, then sign in at ${ctx.cfg.PUBLIC_URL}`),
          flags: MessageFlags.Ephemeral,
        });
      }
      return null;
    }
    const { user } = await ctx.users.upsertFromDiscord({ id: u.id, username: u.username, global_name: u.globalName, avatar: u.avatar, locale: i.locale });
    const prefs = await ctx.users.getPreferences(user.id);
    const locale = prefs.locale;
    if (user.status !== 'active' && i.isRepliable()) {
      await i.reply({
        content: user.status === 'pending'
          ? t(locale, '⏳ حسابك بانتظار موافقة المسؤول. سيتم تفعيله قريبًا.', '⏳ Your account is waiting for admin approval.')
          : t(locale, '⛔ تم تعطيل حسابك.', '⛔ Your account is disabled.'),
        flags: MessageFlags.Ephemeral,
      });
      return null;
    }
    return { user, prefs, locale };
  }

  const ep = (o: InteractionReplyOptions): InteractionReplyOptions => ({ ...o, flags: MessageFlags.Ephemeral });

  async function titleList(i: ChatInputCommandInteraction, locale: L, kind: 'movie' | 'series' | undefined, genre?: string | null) {
    const row = await ctx.catalog.row(kind ? 'popular' : 'trending', { kind, locale, genre: genre ?? undefined });
    if (row.items.length === 0) {
      return i.reply(ep({ content: t(locale, 'لا تتوفر بيانات حاليًا (أضف مفتاح TMDB أو فعّل المحتوى التجريبي).', 'No data available right now (add a TMDB key or enable demo content).') }));
    }
    const items = row.items.slice(0, 10);
    const embed = new EmbedBuilder()
      .setColor(COLORS.cinema)
      .setTitle(kind === 'movie' ? t(locale, '🎬 أفلام رائجة', '🎬 Popular movies') : kind === 'series' ? t(locale, '📺 مسلسلات رائجة', '📺 Popular series') : t(locale, '🍿 الرائج الآن', '🍿 Trending now'))
      .setDescription(items.map((x, n) => `**${n + 1}.** ${x.title}${x.year ? ` (${x.year})` : ''}${x.demo ? ' · 🧪' : ''}`).join('\n'))
      .setFooter({ text: row.stale ? t(locale, 'بيانات مخزنة مؤقتًا', 'cached data') : ctx.providers.attributions()[0] ?? 'NEXUS+' });
    const select = new StringSelectMenuBuilder()
      .setCustomId('nx:title')
      .setPlaceholder(t(locale, 'اختر عنوانًا…', 'Pick a title…'))
      .addOptions(items.map((x) => ({ label: x.title.slice(0, 100), value: x.id.slice(0, 100), description: [x.year, x.kind].filter(Boolean).join(' · ').slice(0, 100) })));
    return i.reply(ep({ embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select), linkRow([t(locale, 'فتح السينما', 'Open cinema'), kind === 'series' ? '/browse/series' : kind === 'movie' ? '/browse/movie' : '/'])] }));
  }

  async function titleCard(i: AnySelectMenuInteraction | ButtonInteraction, userId: string, locale: L, titleId: string) {
    const d = await ctx.catalog.detail(titleId, locale).catch(() => null);
    if (!d) return i.reply(ep({ content: t(locale, 'تعذر تحميل العنوان.', 'Could not load the title.') }));
    const st = await ctx.library.state(userId, titleId);
    const embed = new EmbedBuilder()
      .setColor(COLORS.cinema)
      .setTitle(`${d.title}${d.year ? ` (${d.year})` : ''}`)
      .setDescription((d.overview ?? '').slice(0, 600) || '—')
      .addFields(
        { name: t(locale, 'التقييم', 'Rating'), value: d.rating ? `⭐ ${d.rating.toFixed(1)}` : '—', inline: true },
        { name: t(locale, 'النوع', 'Genres'), value: d.genres.slice(0, 3).join(', ') || '—', inline: true },
      );
    if (d.watchProviders?.offers.length) embed.addFields({ name: t(locale, 'متاح في السعودية على', 'Available in SA on'), value: [...new Set(d.watchProviders.offers.map((o) => o.provider))].slice(0, 6).join(' · ') });
    const id = titleId.slice(0, 80);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`nx:wl:${id}`).setLabel(st.watchlist ? t(locale, 'إزالة من القائمة', 'Remove from list') : t(locale, 'أضف لقائمتي', 'Add to list')).setEmoji(st.watchlist ? '✅' : '➕').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`nx:nt:${id}`).setLabel(st.follow ? t(locale, 'إيقاف التنبيه', 'Stop alerts') : t(locale, 'نبهني', 'Notify me')).setEmoji('🔔').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'فتح', 'Open')).setURL(url(`/title/${encodeURIComponent(titleId)}`)),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'جلسة مشاهدة', 'Watch party')).setURL(url(`/parties/new?title=${encodeURIComponent(titleId)}`)),
    );
    return i.reply(ep({ embeds: [embed], components: [row] }));
  }

  async function notificationsPanel(locale: L, userId: string): Promise<InteractionReplyOptions> {
    const settings = await ctx.notifications.getSettings(userId);
    const channels = await ctx.notifications.channelStatuses(userId);
    const embed = new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle(t(locale, '🔔 مركز الإشعارات', '🔔 Notification Center'))
      .setDescription(
        [
          `${t(locale, 'الكتم المؤقت', 'Muted until')}: ${settings.mutedUntil && new Date(settings.mutedUntil) > new Date() ? `<t:${Math.floor(Date.parse(settings.mutedUntil) / 1000)}:R>` : '—'}`,
          `${t(locale, 'ساعات الهدوء', 'Quiet hours')}: ${settings.quietHours.enabled ? `${settings.quietHours.start} → ${settings.quietHours.end}` : t(locale, 'معطلة', 'off')}`,
          `${t(locale, 'الرسائل الخاصة', 'Discord DM')}: ${channels.discord_dm?.state === 'blocked' ? t(locale, '🔴 مغلقة — فعّل الرسائل الخاصة ثم اضغط «إعادة المحاولة»', '🔴 blocked — enable DMs then press “Retry”') : '🟢'}`,
          settings.allOptionalDisabled ? t(locale, '⚠️ كل الإشعارات الاختيارية متوقفة', '⚠️ All optional notifications are off') : '',
        ].filter(Boolean).join('\n'),
      );
    const enabled = EVENT_TYPES.filter((e) => !e.mandatory && (settings.types[e.id]?.enabled ?? e.defaultEnabled));
    const makeSelect = (cat: 'cinema' | 'football' | 'social') => {
      const defs = EVENT_TYPES.filter((e) => e.category === cat && !e.mandatory).slice(0, 25);
      return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`nx:types:${cat}`)
          .setPlaceholder(cat === 'cinema' ? t(locale, '🎬 تنبيهات السينما', '🎬 Cinema alerts') : cat === 'football' ? t(locale, '⚽ تنبيهات الكورة', '⚽ Football alerts') : t(locale, '👥 تنبيهات الأصدقاء', '👥 Social alerts'))
          .setMinValues(0)
          .setMaxValues(defs.length)
          .addOptions(defs.map((d) => ({ label: d.label[locale].slice(0, 100), value: d.id, default: enabled.some((e) => e.id === d.id) }))),
      );
    };
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('nx:quiet').setLabel(t(locale, 'ساعات الهدوء', 'Quiet hours')).setEmoji('🌙').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('nx:test').setLabel(t(locale, 'إشعار تجريبي', 'Test')).setEmoji('🧪').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('nx:dmretry').setLabel(t(locale, 'إعادة المحاولة', 'Retry DM')).setEmoji('🔁').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('nx:alloff').setLabel(settings.allOptionalDisabled ? t(locale, 'تشغيل الإشعارات', 'Turn on') : t(locale, 'إيقاف الكل', 'All off')).setEmoji('🔕').setStyle(settings.allOptionalDisabled ? ButtonStyle.Success : ButtonStyle.Danger),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'القواعد الذكية', 'Smart rules')).setURL(url('/notifications/rules')),
    );
    return ep({ embeds: [embed], components: [makeSelect('cinema'), makeSelect('football'), makeSelect('social'), buttons] });
  }

  function privacyPanel(locale: L, prefs: Preferences): InteractionReplyOptions {
    const p = prefs.privacy;
    const btn = (key: keyof Preferences['privacy'], ar: string, en: string) =>
      new ButtonBuilder().setCustomId(`nx:pv:${key}`).setLabel(`${p[key] ? '✅' : '⬜'} ${t(locale, ar, en)}`).setStyle(p[key] ? ButtonStyle.Success : ButtonStyle.Secondary);
    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      btn('historyEnabled', 'حفظ سجل المشاهدة', 'Save history'),
      btn('showActivity', 'إظهار نشاطي للأصدقاء', 'Show my activity'),
      btn('hideCurrentlyWatching', 'إخفاء ما أشاهده', 'Hide what I watch'),
    );
    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      btn('useForGroupRecs', 'استخدام ذوقي لتوصيات المجموعة', 'Use my taste for group picks'),
      btn('allowVoiceRadar', 'السماح برادار الرومات الصوتية', 'Allow voice radar'),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'تصدير/حذف البيانات', 'Export/delete data')).setURL(url('/settings/privacy')),
    );
    return ep({
      embeds: [new EmbedBuilder().setColor(COLORS.system).setTitle(t(locale, '🛡️ الخصوصية', '🛡️ Privacy')).setDescription(t(locale, 'المسؤولون لا يرون سجل مشاهدتك. تحكم بما يظهر لأصدقائك هنا.', 'Admins cannot see your watch history. Control what friends see here.'))],
      components: [row1, row2],
    });
  }

  async function runCommand(i: ChatInputCommandInteraction, acc: { user: UserRow; prefs: Preferences; locale: L }) {
    const { user, prefs, locale } = acc;
    switch (i.commandName) {
      case 'cinema':
        return titleList(i, locale, undefined);
      case 'movies':
        return titleList(i, locale, 'movie', i.options.getString('genre'));
      case 'series':
        return titleList(i, locale, 'series');
      case 'search': {
        const q = i.options.getString('query', true);
        const [titles, teams] = await Promise.all([ctx.catalog.search(q, { locale }), ctx.football.searchTeams(q).catch(() => [])]);
        const lines = [
          ...teams.slice(0, 3).map((tm) => `⚽ [${tm.name}](${url(`/football/team/${encodeURIComponent(tm.id)}`)})`),
          ...titles.titles.slice(0, 8).map((x) => `${x.kind === 'movie' ? '🎬' : '📺'} [${x.title}${x.year ? ` (${x.year})` : ''}](${url(`/title/${encodeURIComponent(x.id)}`)})`),
        ];
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.brand).setTitle(`🔎 ${q}`).setDescription(lines.join('\n') || t(locale, 'لا توجد نتائج', 'No results'))], components: [linkRow([t(locale, 'كل النتائج', 'All results'), `/search?q=${encodeURIComponent(q)}`])] }));
      }
      case 'football':
      case 'matches': {
        const offset = Number(i.options.getString('day') ?? '0');
        const date = localDate(new Date(ctx.now()), prefs.timezone, offset);
        const day = await ctx.football.day(date, prefs.timezone);
        const lines = day.matches.slice(0, 20).map((m) => matchLine(m, prefs, locale));
        const embed = new EmbedBuilder()
          .setColor(COLORS.football)
          .setTitle(`⚽ ${t(locale, 'مباريات', 'Matches')} ${date}`)
          .setDescription(lines.join('\n') || (day.emptyReason === 'no_provider' ? t(locale, 'لم يتم إعداد مزود بيانات رياضية بعد.', 'No football data provider configured.') : t(locale, 'لا توجد مباريات.', 'No matches.')))
          .setFooter({ text: `${t(locale, 'آخر تحديث', 'Last update')}: ${day.updatedAt ? new Date(day.updatedAt).toLocaleTimeString('en-GB', { timeZone: prefs.timezone }) : '—'}${prefs.spoiler.enabled ? ' · 🙈 spoiler-free' : ''}` });
        return i.reply(ep({ embeds: [embed], components: [linkRow([t(locale, 'المركز الرياضي', 'Football Center'), '/football'])] }));
      }
      case 'team': {
        const teams = await ctx.football.searchTeams(i.options.getString('name', true));
        const tm = teams[0];
        if (!tm) return i.reply(ep({ content: t(locale, 'لم يتم العثور على الفريق.', 'Team not found.') }));
        const info = await ctx.football.team(tm.id);
        const upcoming = (info?.matches ?? []).filter((m) => m.status === 'scheduled').slice(0, 5).map((m) => matchLine(m, prefs, locale));
        const followed = (await ctx.football.follows(user.id)).some((f) => f.refId === tm.id);
        return i.reply(ep({
          embeds: [new EmbedBuilder().setColor(COLORS.football).setTitle(`⚽ ${tm.name}`).setDescription(upcoming.join('\n') || '—')],
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`nx:ft:${tm.id.slice(0, 80)}`).setLabel(followed ? t(locale, 'إلغاء المتابعة', 'Unfollow') : t(locale, 'متابعة', 'Follow')).setEmoji('⭐').setStyle(followed ? ButtonStyle.Secondary : ButtonStyle.Primary),
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'صفحة الفريق', 'Team page')).setURL(url(`/football/team/${encodeURIComponent(tm.id)}`)),
          )],
        }));
      }
      case 'follow': {
        const type = i.options.getString('type', true);
        const q = i.options.getString('query', true);
        if (type === 'team') {
          const teams = (await ctx.football.searchTeams(q)).slice(0, 25);
          if (!teams.length) return i.reply(ep({ content: t(locale, 'لا توجد نتائج.', 'No results.') }));
          return i.reply(ep({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('nx:followteam').setPlaceholder(t(locale, 'اختر الفرق', 'Pick teams')).setMinValues(1).setMaxValues(Math.min(5, teams.length)).addOptions(teams.map((tm) => ({ label: tm.name.slice(0, 100), value: tm.id.slice(0, 100) }))))] }));
        }
        const res = (await ctx.catalog.search(q, { locale })).titles.filter((x) => x.kind !== 'movie').slice(0, 25);
        if (!res.length) return i.reply(ep({ content: t(locale, 'لا توجد نتائج.', 'No results.') }));
        return i.reply(ep({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('nx:followseries').setPlaceholder(t(locale, 'اختر المسلسل', 'Pick series')).setMinValues(1).setMaxValues(Math.min(5, res.length)).addOptions(res.map((x) => ({ label: x.title.slice(0, 100), value: x.id.slice(0, 100), description: String(x.year ?? '') }))))] }));
      }
      case 'unfollow': {
        const [teams, series] = await Promise.all([ctx.football.follows(user.id), ctx.library.list(user.id, 'follow', 20)]);
        const opts = [
          ...teams.map((f) => ({ label: `⚽ ${f.name}`.slice(0, 100), value: `f:${f.kind}:${f.refId}`.slice(0, 100) })),
          ...series.map((x) => ({ label: `📺 ${(x.snapshot as { title?: string } | null)?.title ?? x.titleId}`.slice(0, 100), value: `t:${x.titleId}`.slice(0, 100) })),
        ].slice(0, 25);
        if (!opts.length) return i.reply(ep({ content: t(locale, 'لا تتابع أي شيء بعد.', 'You are not following anything yet.') }));
        return i.reply(ep({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('nx:unfollow').setMinValues(1).setMaxValues(opts.length).setPlaceholder(t(locale, 'اختر لإلغاء المتابعة', 'Pick to unfollow')).addOptions(opts))] }));
      }
      case 'watchparty': {
        const q = i.options.getString('title');
        let titleId: string | null = null;
        let title: string | undefined;
        if (q) {
          const hit = (await ctx.catalog.search(q, { locale })).titles[0];
          if (hit) {
            titleId = hit.id;
            title = hit.title;
          }
        }
        const party = await ctx.parties.create(user.id, { name: title ? `🍿 ${title}` : t(locale, '🍿 جلسة مشاهدة', '🍿 Watch party'), type: 'friends', visibility: 'friends', mode: 'host', titleId, guildId: i.guildId ?? null }, title ? { title } : null);
        return i.reply({
          embeds: [new EmbedBuilder().setColor(COLORS.brand).setTitle(t(locale, '🍿 بدأت جلسة مشاهدة!', '🍿 Watch party started!')).setDescription(`${title ?? ''}\n${t(locale, 'الكود', 'Code')}: **${party.code}**`)],
          components: [linkRow([t(locale, 'الانضمام للمشاهدة', 'Join'), `/party/${party.id}`])],
          flags: i.guildId && i.channel && 'send' in i.channel ? undefined : MessageFlags.Ephemeral,
        });
      }
      case 'join': {
        const p = await ctx.parties.byCode(i.options.getString('code', true));
        if (!p || p.status === 'ended') return i.reply(ep({ content: t(locale, 'الجلسة غير موجودة أو انتهت.', 'Party not found or ended.') }));
        const ok = await ctx.parties.canJoin(p, user.id);
        if (!ok.ok) return i.reply(ep({ content: t(locale, `لا يمكنك الانضمام (${ok.reason}).`, `You can't join (${ok.reason}).`) }));
        return i.reply(ep({ content: `🍿 ${p.name}`, components: [linkRow([t(locale, 'انضمام', 'Join'), `/party/${p.id}`])] }));
      }
      case 'notifications':
        return i.reply(await notificationsPanel(locale, user.id));
      case 'mute': {
        const minutes = Number(i.options.getString('duration', true));
        const until = minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
        await ctx.notifications.updateSettings(user.id, { mutedUntil: until });
        return i.reply(ep({ content: until ? `🔕 ${t(locale, 'تم الكتم حتى', 'Muted until')} <t:${Math.floor(Date.parse(until) / 1000)}:t>` : `🔔 ${t(locale, 'تم إلغاء الكتم', 'Unmuted')}` }));
      }
      case 'profile': {
        const [wl, fav, follows, cont] = await Promise.all([ctx.library.listIds(user.id, 'watchlist'), ctx.library.listIds(user.id, 'favorite'), ctx.football.follows(user.id), ctx.library.continueWatching(user.id, 3)]);
        const embed = new EmbedBuilder()
          .setColor(COLORS.brand)
          .setTitle(`👤 ${user.displayName}`)
          .addFields(
            { name: t(locale, 'قائمة المشاهدة', 'Watchlist'), value: String(wl.length), inline: true },
            { name: t(locale, 'المفضلة', 'Favorites'), value: String(fav.length), inline: true },
            { name: t(locale, 'الفرق المتابعة', 'Teams'), value: follows.filter((f) => f.kind === 'team').map((f) => f.name).slice(0, 5).join(', ') || '—' },
            { name: t(locale, 'أكمل المشاهدة', 'Continue'), value: cont.map((c) => (c.snapshot as { title?: string } | null)?.title ?? c.titleId).join('\n') || '—' },
          );
        return i.reply(ep({ embeds: [embed], components: [linkRow([t(locale, 'الملف الشخصي', 'Profile'), '/profile'])] }));
      }
      case 'watchlist': {
        const items = await ctx.library.list(user.id, 'watchlist', 15);
        const lines = items.map((x) => `• [${(x.snapshot as { title?: string } | null)?.title ?? x.titleId}](${url(`/title/${encodeURIComponent(x.titleId)}`)})`);
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.cinema).setTitle(t(locale, '📌 قائمة المشاهدة', '📌 Watchlist')).setDescription(lines.join('\n') || '—')] }));
      }
      case 'continue': {
        const items = await ctx.library.continueWatching(user.id, 8);
        const lines = items.map((x) => {
          const pct = x.duration ? Math.round((x.position / x.duration) * 100) : 0;
          const ep2 = x.season ? ` S${x.season}E${x.episode}` : '';
          return `▶︎ [${(x.snapshot as { title?: string } | null)?.title ?? x.titleId}${ep2}](${url(`/watch/${encodeURIComponent(x.titleId)}?s=${x.season}&e=${x.episode}`)}) · ${pct}%`;
        });
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.cinema).setTitle(t(locale, '⏯️ أكمل المشاهدة', '⏯️ Continue watching')).setDescription(lines.join('\n') || '—')] }));
      }
      case 'settings': {
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('nx:lang').setLabel(locale === 'ar' ? 'English' : 'العربية').setEmoji('🌐').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('nx:spoiler').setLabel(`${prefs.spoiler.enabled ? '✅' : '⬜'} ${t(locale, 'منع حرق النتائج', 'Spoiler protection')}`).setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('nx:notif').setLabel(t(locale, 'الإشعارات', 'Notifications')).setEmoji('🔔').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'كل الإعدادات', 'All settings')).setURL(url('/settings')),
        );
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.system).setTitle(t(locale, '⚙️ الإعدادات', '⚙️ Settings')).setDescription(`${t(locale, 'المنطقة الزمنية', 'Time zone')}: ${prefs.timezone}`)], components: [row] }));
      }
      case 'privacy':
        return i.reply(privacyPanel(locale, prefs));
      case 'invite': {
        const installUrl = ctx.cfg.DISCORD_CLIENT_ID ? `https://discord.com/oauth2/authorize?client_id=${ctx.cfg.DISCORD_CLIENT_ID}` : null;
        const lines = [t(locale, 'شارك هذا الرابط مع صديقك لإضافة NEXUS+ إلى حسابه:', 'Share this link so a friend can add NEXUS+:'), installUrl ?? '—', t(locale, 'ملاحظة: قد يحتاج حسابه موافقة المسؤول أولًا.', 'Note: their account may need admin approval first.')];
        return i.reply(ep({ content: lines.join('\n') }));
      }
      case 'status': {
        const st = ctx.providers.status().filter((p) => p.configured);
        const icon = (s2: string) => (s2 === 'ok' ? '🟢' : s2 === 'degraded' ? '🟡' : s2 === 'disabled' ? '⚪' : '🔴');
        const lines = st.map((p) => `${icon(p.state)} ${p.name}${p.demo ? ' 🧪' : ''}`);
        lines.unshift(`${ctx.discord.ready() ? '🟢' : '🔴'} Discord Bot`, `${ctx.monitor.level === 'normal' ? '🟢' : ctx.monitor.level === 'elevated' ? '🟡' : '🔴'} ${t(locale, 'الخادم', 'Server')}`);
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.system).setTitle(t(locale, '📡 حالة الخدمات', '📡 Service status')).setDescription(lines.join('\n'))], components: [linkRow([t(locale, 'صفحة الحالة', 'Status page'), '/status'])] }));
      }
      case 'help':
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.brand).setTitle(t(locale, '❓ المساعدة', '❓ Help')).setDescription(t(locale, '/cinema /movies /series — السينما\n/football /matches /team — الكورة\n/watchparty /join — المشاهدة الجماعية\n/notifications /mute — الإشعارات\n/profile /watchlist /continue — حسابك\n/settings /privacy — الإعدادات', '/cinema /movies /series — cinema\n/football /matches /team — football\n/watchparty /join — watch parties\n/notifications /mute — notifications\n/profile /watchlist /continue — your account\n/settings /privacy — settings'))], components: [linkRow([t(locale, 'دليل الاستخدام', 'User guide'), '/help'])] }));
      case 'admin': {
        if (!can(user.role, 'admin.view')) return i.reply(ep({ content: t(locale, '⛔ هذا الأمر للمسؤولين المخولين في المنصة فقط.', '⛔ Platform admins only.') }));
        if (!i.guildId) return;
        const cfg = await ctx.guild.config(i.guildId);
        const row = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(new ChannelSelectMenuBuilder().setCustomId('nx:ch:movies').setPlaceholder(t(locale, 'قناة إشعارات الأفلام', 'Movies channel')).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1));
        const row2 = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(new ChannelSelectMenuBuilder().setCustomId('nx:ch:sports').setPlaceholder(t(locale, 'قناة إشعارات الرياضة', 'Sports channel')).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1));
        const row3 = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(new ChannelSelectMenuBuilder().setCustomId('nx:ch:parties').setPlaceholder(t(locale, 'قناة إشعارات التجمعات', 'Gatherings channel')).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1));
        const row4 = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('nx:announce').setLabel(t(locale, 'إعلان جديد', 'New announcement')).setEmoji('📣').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t(locale, 'لوحة الإدارة', 'Admin dashboard')).setURL(url('/admin')),
        );
        const desc = `🎬 ${cfg.channels.movies ? `<#${cfg.channels.movies}>` : '—'}\n⚽ ${cfg.channels.sports ? `<#${cfg.channels.sports}>` : '—'}\n👥 ${cfg.channels.parties ? `<#${cfg.channels.parties}>` : '—'}`;
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.system).setTitle(t(locale, '🛠️ إدارة NEXUS+ في هذا السيرفر', '🛠️ NEXUS+ server admin')).setDescription(desc)], components: [row, row2, row3, row4] }));
      }
      case 'diagnose': {
        const discordAdmin = i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
        if (!can(user.role, 'admin.view') && !discordAdmin) return i.reply(ep({ content: t(locale, '⛔ للمخولين فقط.', '⛔ Authorized users only.') }));
        if (!i.guildId) return i.reply(ep({ content: t(locale, 'استخدم الأمر داخل سيرفر.', 'Use inside a server.') }));
        const cfg = await ctx.guild.config(i.guildId);
        const checks = await ctx.discord.diagnose(i.guildId, { channels: cfg.channels });
        const group = (st: string, icon: string, title: string) => {
          const rows = checks.filter((c) => c.state === st);
          return rows.length ? `**${icon} ${title}**\n${rows.map((c) => `• ${c.label[locale]} — ${c.detail[locale]}`).join('\n')}` : '';
        };
        const text = [group('available', '🟢', t(locale, 'المميزات المتاحة', 'Available')), group('limited', '🟡', t(locale, 'المميزات المحدودة', 'Limited')), group('unavailable', '🔴', t(locale, 'المميزات غير المتاحة', 'Unavailable'))].filter(Boolean).join('\n\n');
        return i.reply(ep({ embeds: [new EmbedBuilder().setColor(COLORS.system).setTitle('🩺 /diagnose').setDescription(text)] }));
      }
    }
  }

  async function handleCommand(i: ChatInputCommandInteraction) {
    const acc = await account(i);
    if (!acc) return;
    const first = !acc.user.onboarded && !['help', 'status', 'diagnose', 'admin'].includes(i.commandName);
    if (first) await ctx.users.completeOnboarding(acc.user.id);
    await runCommand(i, acc);
    // First use: run the command they asked for, then show the welcome panel as a private follow-up.
    if (first && (i.replied || i.deferred)) await i.followUp(onboardingPanel(acc.locale, ctx.cfg.PUBLIC_URL)).catch(() => undefined);
  }

  async function handleComponent(i: ButtonInteraction | AnySelectMenuInteraction) {
    const acc = await account(i);
    if (!acc) return;
    const { user, prefs, locale } = acc;
    const [, action, ...rest] = i.customId.split(':');
    const arg = rest.join(':');
    const ok = (msg: string) => i.reply(ep({ content: msg }));
    switch (action) {
      case 'title':
        if (i.isStringSelectMenu()) return titleCard(i, user.id, locale, i.values[0]!);
        return;
      case 'wl': {
        const st = await ctx.library.state(user.id, arg);
        const summary = (await ctx.catalog.summaries([arg])).get(arg);
        if (st.watchlist) await ctx.library.remove(user.id, arg, 'watchlist');
        else await ctx.library.add(user.id, arg, 'watchlist', summary);
        return ok(st.watchlist ? t(locale, 'تمت الإزالة من قائمتك.', 'Removed from your list.') : t(locale, '✅ أضيف إلى قائمتك.', '✅ Added to your list.'));
      }
      case 'nt': {
        const st = await ctx.library.state(user.id, arg);
        const summary = (await ctx.catalog.summaries([arg])).get(arg);
        if (st.follow) await ctx.library.remove(user.id, arg, 'follow');
        else await ctx.library.add(user.id, arg, 'follow', summary);
        return ok(st.follow ? t(locale, 'تم إيقاف التنبيهات لهذا العنوان.', 'Alerts off for this title.') : t(locale, '🔔 سننبهك بالجديد.', "🔔 We'll let you know."));
      }
      case 'ft': {
        const follows = await ctx.football.follows(user.id);
        if (follows.some((f) => f.refId === arg)) {
          await ctx.football.unfollow(user.id, 'team', arg);
          return ok(t(locale, 'تم إلغاء المتابعة.', 'Unfollowed.'));
        }
        const team = await ctx.football.team(arg);
        await ctx.football.follow(user.id, 'team', arg, team?.team?.name ?? arg, team?.team?.crest);
        return ok(t(locale, '⭐ تمت المتابعة.', '⭐ Following.'));
      }
      case 'followteam':
        if (!i.isStringSelectMenu()) return;
        for (const id of i.values) {
          const team = await ctx.football.team(id);
          await ctx.football.follow(user.id, 'team', id, team?.team?.name ?? id, team?.team?.crest);
        }
        return ok(t(locale, '⭐ تمت متابعة الفرق.', '⭐ Teams followed.'));
      case 'followseries':
        if (!i.isStringSelectMenu()) return;
        for (const id of i.values) await ctx.library.add(user.id, id, 'follow', (await ctx.catalog.summaries([id])).get(id));
        return ok(t(locale, '📺 ستصلك تنبيهات الحلقات الجديدة.', '📺 You will get new-episode alerts.'));
      case 'unfollow':
        if (!i.isStringSelectMenu()) return;
        for (const v of i.values) {
          if (v.startsWith('f:')) {
            const [, kind, ...ref] = v.split(':');
            await ctx.football.unfollow(user.id, kind as 'team', ref.join(':'));
          } else await ctx.library.remove(user.id, v.slice(2), 'follow');
        }
        return ok(t(locale, 'تم.', 'Done.'));
      case 'notif':
        return i.reply(await notificationsPanel(locale, user.id));
      case 'types': {
        if (!i.isStringSelectMenu()) return;
        const cat = arg;
        const settings = await ctx.notifications.getSettings(user.id);
        const types = { ...settings.types };
        for (const d of EVENT_TYPES.filter((e) => e.category === cat && !e.mandatory)) {
          types[d.id] = { enabled: i.values.includes(d.id), channels: settings.types[d.id]?.channels ?? d.defaultChannels };
        }
        await ctx.notifications.updateSettings(user.id, { types });
        return ok(t(locale, '✅ تم حفظ تفضيلاتك (وتظهر في الموقع أيضًا).', '✅ Saved (synced with the web app).'));
      }
      case 'test': {
        const res = await ctx.notifications.test(user.id, ['in_app', 'discord_dm']);
        return ok(`🧪 ${res.status}`);
      }
      case 'dmretry':
        await ctx.notifications.resetChannel(user.id, 'discord_dm');
        return ok(t(locale, 'سنحاول الإرسال في الخاص مرة أخرى.', 'We will try DMs again.'));
      case 'alloff': {
        const settings = await ctx.notifications.getSettings(user.id);
        await ctx.notifications.updateSettings(user.id, { allOptionalDisabled: !settings.allOptionalDisabled });
        return ok(settings.allOptionalDisabled ? t(locale, '🔔 أعيد تشغيل الإشعارات.', '🔔 Notifications on.') : t(locale, '🔕 أوقفت كل الإشعارات الاختيارية. (تنبيهات الأمان مستمرة)', '🔕 Optional notifications off (security alerts continue).'));
      }
      case 'quiet': {
        if (!i.isButton()) return;
        const settings = await ctx.notifications.getSettings(user.id);
        const modal = new ModalBuilder().setCustomId('nx:quietm').setTitle(t(locale, 'ساعات الهدوء', 'Quiet hours'));
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('start').setLabel(t(locale, 'من (مثال 01:00) — اتركه فارغًا للتعطيل', 'From (e.g. 01:00) — empty to disable')).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(5).setValue(settings.quietHours.enabled ? settings.quietHours.start : '')),
          new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('end').setLabel(t(locale, 'إلى (مثال 10:00)', 'To (e.g. 10:00)')).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(5).setValue(settings.quietHours.end)),
        );
        return i.showModal(modal);
      }
      case 'privacy':
        return i.reply(privacyPanel(locale, prefs));
      case 'pv': {
        const key = arg as keyof Preferences['privacy'];
        if (!(key in prefs.privacy)) return;
        const next = await ctx.users.updatePreferences(user.id, { privacy: { [key]: !prefs.privacy[key] } });
        return i.reply(privacyPanel(locale, next));
      }
      case 'lang':
        await ctx.users.updatePreferences(user.id, { locale: locale === 'ar' ? 'en' : 'ar' });
        return ok(locale === 'ar' ? 'Language: English ✅' : 'اللغة: العربية ✅');
      case 'spoiler': {
        const next = await ctx.users.updatePreferences(user.id, { spoiler: { enabled: !prefs.spoiler.enabled } });
        return ok(next.spoiler.enabled ? t(locale, '🙈 تم تفعيل منع حرق النتائج.', '🙈 Spoiler protection on.') : t(locale, 'تم إيقاف منع حرق النتائج.', 'Spoiler protection off.'));
      }
      case 'teams':
      case 'series': {
        if (!i.isButton()) return;
        const modal = new ModalBuilder().setCustomId(`nx:${action}m`).setTitle(action === 'teams' ? t(locale, 'الفرق المفضلة', 'Favorite teams') : t(locale, 'متابعة مسلسل', 'Follow a series'));
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('q').setLabel(t(locale, 'اكتب الاسم', 'Type a name')).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60)));
        return i.showModal(modal);
      }
      case 'ch': {
        if (!i.isChannelSelectMenu() || !i.guildId) return;
        if (!can(user.role, 'guild.configure')) return ok('⛔');
        const cfg = await ctx.guild.config(i.guildId);
        await ctx.guild.updateConfig(i.guildId, { channels: { ...cfg.channels, [arg]: i.values[0] ?? null } }, user.id);
        return ok(t(locale, '✅ تم حفظ القناة.', '✅ Channel saved.'));
      }
      case 'announce': {
        if (!i.isButton()) return;
        if (!can(user.role, 'announcements.send')) return ok('⛔');
        const modal = new ModalBuilder().setCustomId('nx:announcem').setTitle(t(locale, 'إعلان جديد', 'New announcement'));
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('kind').setLabel('movies / sports / parties').setStyle(TextInputStyle.Short).setRequired(true).setValue('parties').setMaxLength(10)),
          new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('title').setLabel(t(locale, 'العنوان', 'Title')).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200)),
          new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('body').setLabel(t(locale, 'النص', 'Text')).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1500)),
        );
        return i.showModal(modal);
      }
    }
  }

  async function handleModal(i: ModalSubmitInteraction) {
    const acc = await account(i);
    if (!acc) return;
    const { user, locale } = acc;
    const id = i.customId;
    if (id === 'nx:quietm') {
      const start = i.fields.getTextInputValue('start').trim();
      const end = i.fields.getTextInputValue('end').trim() || '10:00';
      const valid = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (start && (!valid.test(start) || !valid.test(end))) return i.reply(ep({ content: t(locale, 'صيغة الوقت غير صحيحة (HH:MM).', 'Invalid time (HH:MM).') }));
      const settings = await ctx.notifications.getSettings(user.id);
      await ctx.notifications.updateSettings(user.id, { quietHours: { ...settings.quietHours, enabled: !!start, start: start || settings.quietHours.start, end } });
      return i.reply(ep({ content: start ? `🌙 ${start} → ${end}` : t(locale, 'تم تعطيل ساعات الهدوء.', 'Quiet hours disabled.') }));
    }
    if (id === 'nx:teamsm' || id === 'nx:seriesm') {
      const q = i.fields.getTextInputValue('q');
      if (id === 'nx:teamsm') {
        const teams = (await ctx.football.searchTeams(q)).slice(0, 25);
        if (!teams.length) return i.reply(ep({ content: t(locale, 'لا توجد نتائج.', 'No results.') }));
        return i.reply(ep({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('nx:followteam').setMinValues(1).setMaxValues(Math.min(5, teams.length)).addOptions(teams.map((tm) => ({ label: tm.name.slice(0, 100), value: tm.id.slice(0, 100) }))))] }));
      }
      const res = (await ctx.catalog.search(q, { locale })).titles.filter((x) => x.kind !== 'movie').slice(0, 25);
      if (!res.length) return i.reply(ep({ content: t(locale, 'لا توجد نتائج.', 'No results.') }));
      return i.reply(ep({ components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('nx:followseries').setMinValues(1).setMaxValues(Math.min(5, res.length)).addOptions(res.map((x) => ({ label: x.title.slice(0, 100), value: x.id.slice(0, 100) }))))] }));
    }
    if (id === 'nx:announcem' && i.guildId) {
      if (!can(user.role, 'announcements.send')) return i.reply(ep({ content: '⛔' }));
      const kind = i.fields.getTextInputValue('kind').trim() as 'movies';
      try {
        const res = await ctx.guild.announce(
          { guildId: i.guildId, channelKind: kind, kind: 'manual', title: i.fields.getTextInputValue('title'), body: i.fields.getTextInputValue('body') ?? '', buttons: [], mentionRole: true },
          { id: user.id, canEveryone: false },
        );
        return i.reply(ep({ content: res?.status === 'sent' ? '📣 ✅' : `⚠️ ${res?.error ?? res?.status}` }));
      } catch (err) {
        return i.reply(ep({ content: `⚠️ ${(err as Error).message}` }));
      }
    }
  }

  client.on(Events.InteractionCreate, (i) => {
    void (async () => {
      try {
        if (i.isChatInputCommand()) await handleCommand(i);
        else if (i.isButton() || i.isAnySelectMenu()) await handleComponent(i);
        else if (i.isModalSubmit()) await handleModal(i);
      } catch (err) {
        ctx.log.error({ err }, 'interaction failed');
        if (i.isRepliable() && !i.replied && !i.deferred) await i.reply({ content: '⚠️ حدث خطأ غير متوقع. حاول لاحقًا. | Unexpected error.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
    })();
  });

  // Voice radar: only for users who opted in AND whose friends opted in; guild must enable it.
  client.on(Events.VoiceStateUpdate, (oldState: VoiceState, newState: VoiceState) => {
    void (async () => {
      if (!newState.channelId || oldState.channelId === newState.channelId || !newState.member) return;
      const cfg = await ctx.guild.config(newState.guild.id);
      if (!cfg.voiceRadar) return;
      const subject = await ctx.users.byDiscordId(newState.member.id);
      if (!subject || subject.status !== 'active') return;
      const subjectPrefs = await ctx.users.getPreferences(subject.id);
      if (!subjectPrefs.privacy.allowVoiceRadar) return;
      const watchers = await ctx.db.select({ userId: s.friendFollows.userId }).from(s.friendFollows).where(eq(s.friendFollows.friendId, subject.id));
      if (watchers.length === 0) return;
      const bucket = Math.floor(Date.now() / (30 * 60_000));
      await ctx.notifications.emit({
        type: 'social.friend_voice_join',
        dedupeKey: `voice:${subject.id}:${newState.channelId}:${bucket}`,
        occurredAt: new Date().toISOString(),
        title: { ar: `🎧 ${subject.displayName} دخل روم صوتي`, en: `🎧 ${subject.displayName} joined voice` },
        body: { ar: newState.channel?.name ?? '', en: newState.channel?.name ?? '' },
        audience: watchers.map((w) => w.userId),
        subjects: { actorUserId: subject.id, friendIds: [subject.id] },
      });
    })().catch((err) => ctx.log.warn({ err }, 'voice radar failed'));
  });
}

export async function memberOfConfiguredGuild(ctx: Ctx, discordId: string): Promise<boolean | null> {
  if (!ctx.cfg.DISCORD_GUILD_ID) return null;
  return ctx.discord.isGuildMember(ctx.cfg.DISCORD_GUILD_ID, discordId);
}

