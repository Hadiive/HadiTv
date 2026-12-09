/**
 * Environment adapter: the same UI runs as a Discord Activity (iframe inside Discord,
 * desktop or mobile), a normal website, or an installed PWA.
 */
import { setBearer } from './api';

export type Surface = 'discord' | 'pwa' | 'browser';

export interface EnvInfo {
  surface: Surface;
  mobile: boolean;
  instanceId: string | null;
  guildId: string | null;
  channelId: string | null;
  canPush: boolean;
}

const params = new URLSearchParams(location.search);
const inDiscord = params.has('frame_id') && params.has('instance_id');

export const env: EnvInfo = {
  surface: inDiscord ? 'discord' : matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone ? 'pwa' : 'browser',
  mobile: params.get('platform') === 'mobile' || /Android|iPhone|iPad/i.test(navigator.userAgent),
  instanceId: params.get('instance_id'),
  guildId: params.get('guild_id'),
  channelId: params.get('channel_id'),
  canPush: !inDiscord && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
};

type Sdk = import('@discord/embedded-app-sdk').DiscordSDK;
let sdk: Sdk | null = null;

export function discordSdk() {
  return sdk;
}

export interface ActivityLogin {
  ok: boolean;
  error?: string;
  sessionToken?: string;
}

/**
 * Discord Activity login: authorize → server exchanges the code (secret stays on the
 * server) → authenticate the SDK with the returned access token.
 */
export async function bootDiscord(config: { discordClientId: string | null; activityUrlMappings: Array<{ prefix: string; target: string }> }): Promise<ActivityLogin> {
  if (env.surface !== 'discord') return { ok: false, error: 'not_in_discord' };
  if (!config.discordClientId) return { ok: false, error: 'activity_not_configured' };
  const { DiscordSDK, patchUrlMappings } = await import('@discord/embedded-app-sdk');
  if (config.activityUrlMappings.length) patchUrlMappings(config.activityUrlMappings, { patchFetch: true, patchWebSocket: true, patchXhr: true, patchSrcAttributes: true });
  sdk = new DiscordSDK(config.discordClientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({ client_id: config.discordClientId, response_type: 'code', state: '', prompt: 'none', scope: ['identify', 'guilds'] });
  const res = await fetch('/api/auth/activity', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  const data = (await res.json().catch(() => ({}))) as { accessToken?: string; sessionToken?: string; message?: string; error?: string };
  if (!res.ok || !data.accessToken || !data.sessionToken) return { ok: false, error: data.message ?? data.error ?? 'login_failed' };
  await sdk.commands.authenticate({ access_token: data.accessToken });
  setBearer(data.sessionToken);
  return { ok: true, sessionToken: data.sessionToken };
}

/** Opens a link outside the Discord iframe (Discord shows its own confirmation). */
export async function openExternal(url: string) {
  if (sdk) {
    try {
      await sdk.commands.openExternalLink({ url });
      return;
    } catch {
      /* fall through */
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
