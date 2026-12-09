import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  EntryPointCommandHandlerType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';

/**
 * Discord does NOT support Arabic ("ar") for command name/description
 * localisations, so command names stay English and descriptions include an
 * Arabic hint. All responses are localised per user preference (Arabic default).
 */
const EVERYWHERE = [InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel];
const BOTH_INSTALLS = [ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall];

function cmd(name: string, en: string, ar: string, opts: { guildOnly?: boolean; userInstall?: boolean } = {}) {
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(`${en} · ${ar}`.slice(0, 100))
    .setIntegrationTypes(opts.guildOnly ? [ApplicationIntegrationType.GuildInstall] : BOTH_INSTALLS)
    .setContexts(opts.guildOnly ? [InteractionContextType.Guild] : EVERYWHERE);
}

export function buildCommands(): RESTPostAPIApplicationCommandsJSONBody[] {
  const list = [
    cmd('cinema', 'Open the cinema', 'فتح قسم السينما'),
    cmd('movies', 'Browse movies', 'استعراض الأفلام').addStringOption((o) => o.setName('genre').setDescription('Genre · النوع').setRequired(false)),
    cmd('series', 'Browse series', 'استعراض المسلسلات'),
    cmd('search', 'Search everything', 'البحث الشامل').addStringOption((o) => o.setName('query').setDescription('Search text · نص البحث').setRequired(true).setMaxLength(100)),
    cmd('football', 'Open the Football Center', 'فتح المركز الرياضي'),
    cmd('matches', "Today's matches", 'مباريات اليوم').addStringOption((o) =>
      o.setName('day').setDescription('Day · اليوم').addChoices({ name: 'Yesterday · الأمس', value: '-1' }, { name: 'Today · اليوم', value: '0' }, { name: 'Tomorrow · الغد', value: '1' }),
    ),
    cmd('team', 'Team info', 'معلومات فريق').addStringOption((o) => o.setName('name').setDescription('Team name · اسم الفريق').setRequired(true).setMaxLength(60)),
    cmd('follow', 'Follow a team or series', 'متابعة فريق أو مسلسل')
      .addStringOption((o) => o.setName('type').setDescription('Type · النوع').setRequired(true).addChoices({ name: 'Team · فريق', value: 'team' }, { name: 'Series · مسلسل', value: 'series' }))
      .addStringOption((o) => o.setName('query').setDescription('Name · الاسم').setRequired(true).setMaxLength(80)),
    cmd('unfollow', 'Unfollow', 'إلغاء المتابعة'),
    cmd('watchparty', 'Create a watch party', 'إنشاء جلسة مشاهدة').addStringOption((o) => o.setName('title').setDescription('Movie/series (optional) · الفيلم أو المسلسل').setMaxLength(80)),
    cmd('join', 'Join a party', 'الانضمام إلى جلسة').addStringOption((o) => o.setName('code').setDescription('Party code · كود الجلسة').setRequired(true).setMaxLength(8)),
    cmd('notifications', 'Your notification center', 'مركز الإشعارات الشخصي'),
    cmd('mute', 'Mute notifications temporarily', 'كتم الإشعارات مؤقتًا').addStringOption((o) =>
      o.setName('duration').setDescription('Duration · المدة').setRequired(true).addChoices(
        { name: '1h · ساعة', value: '60' },
        { name: '3h · 3 ساعات', value: '180' },
        { name: '8h · 8 ساعات', value: '480' },
        { name: '24h · يوم', value: '1440' },
        { name: 'Unmute · إلغاء الكتم', value: '0' },
      ),
    ),
    cmd('profile', 'Your profile', 'الملف الشخصي'),
    cmd('watchlist', 'Your watchlist', 'قائمة المشاهدة'),
    cmd('continue', 'Continue watching', 'متابعة المشاهدة'),
    cmd('settings', 'Settings', 'الإعدادات'),
    cmd('privacy', 'Privacy settings', 'إعدادات الخصوصية'),
    cmd('invite', 'Invite a friend', 'دعوة صديق'),
    cmd('status', 'Platform status', 'حالة خدمات المنصة'),
    cmd('help', 'Help', 'المساعدة'),
    cmd('admin', 'Administration (authorized)', 'الإدارة للمخولين', { guildOnly: true }).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    cmd('diagnose', 'Check bot permissions (authorized)', 'فحص النظام والصلاحيات', { guildOnly: true }),
  ].map((c) => c.toJSON());

  // Activity entry point: Discord launches the Activity and posts the message.
  const entry = {
    name: 'launch',
    description: 'Launch NEXUS+ · تشغيل NEXUS+',
    type: ApplicationCommandType.PrimaryEntryPoint,
    handler: EntryPointCommandHandlerType.DiscordLaunchActivity,
    integration_types: BOTH_INSTALLS,
    contexts: EVERYWHERE,
  } as unknown as RESTPostAPIApplicationCommandsJSONBody;

  return [...list, entry];
}
