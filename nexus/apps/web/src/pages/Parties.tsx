import { useState } from 'react';
import { PARTY_TYPES, type PartyType } from '@nexus/shared';
import { enc, get, post } from '../lib/api';
import { env } from '../lib/env';
import { fmtDate, fmtTime, useT } from '../lib/i18n';
import { navigate, query } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { Avatar, ErrorBox, Icon, Link, Setting, Switch } from '../components/ui';

export interface PartyListItem {
  id: string;
  code: string;
  name: string;
  type: string;
  visibility: string;
  status: string;
  titleId: string | null;
  matchId: string | null;
  scheduledAt: string | null;
  snapshot: { title?: string; poster?: string | null; matchLabel?: string } | null;
  host: { displayName: string; avatarUrl: string | null };
  participants: number;
  maxParticipants: number;
  canJoin: boolean;
  invited: boolean;
}

export function PartyCard({ p }: { p: PartyListItem }) {
  const t = useT();
  const { prefs } = useSession();
  const tz = prefs?.timezone ?? 'Asia/Riyadh';
  return (
    <div className="card party-card">
      <div className="thumb">{p.snapshot?.poster ? <img src={p.snapshot.poster} alt="" /> : <div style={{ display: 'grid', placeItems: 'center', height: '100%', fontSize: 28 }}>{p.matchId ? '⚽' : '🍿'}</div>}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <b style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</b>
        <div className="small muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.snapshot?.title ?? p.snapshot?.matchLabel ?? t('لم يُحدد المحتوى بعد', 'Content not chosen yet')}</div>
        <div className="row-flex tiny dim" style={{ marginTop: 6 }}>
          <Avatar name={p.host.displayName} url={p.host.avatarUrl} size="sm" />
          <span>{p.host.displayName}</span>
          <span>· 👥 {p.participants}/{p.maxParticipants}</span>
          {p.status === 'scheduled' && p.scheduledAt && <span className="pill violet">{fmtDate(p.scheduledAt, t.locale, tz)} {fmtTime(p.scheduledAt, t.locale, tz)}</span>}
          {p.status === 'playing' && <span className="pill green live">{t('يعرض الآن', 'Playing')}</span>}
          {p.invited && <span className="pill cyan">{t('مدعو', 'Invited')}</span>}
        </div>
      </div>
      {p.canJoin && <button className="btn sm primary" onClick={() => navigate(`/watch/party?party=${p.id}`)}>{t('انضم', 'Join')}</button>}
    </div>
  );
}

export function PartiesPage({ search, create }: { search: string; create: boolean }) {
  const t = useT();
  const { data, error, reload } = useData<PartyListItem[]>('/api/parties');
  return (
    <>
      <div className="row-flex" style={{ marginBottom: 18 }}>
        <div>
          <h1 className="h1">{t('المشاهدة الجماعية', 'Watch parties')}</h1>
          <p className="sub small" style={{ margin: 0 }}>{t('كل شخص يشغّل الفيديو من مصدره المصرّح به على جهازه — NEXUS+ يزامن التحكم فقط.', 'Everyone plays from their own authorised source on their own device — NEXUS+ only syncs the controls.')}</p>
        </div>
        <span className="spacer" />
        {!create && <Link to="/parties/new" className="btn primary"><Icon name="plus" /> {t('جلسة جديدة', 'New party')}</Link>}
      </div>
      {create && <CreateParty search={search} onCancel={() => navigate('/parties')} />}
      {error && <ErrorBox error={error} retry={reload} />}
      {!create && data?.length === 0 && <div className="empty"><div className="big">🍿</div>{t('لا توجد جلسات نشطة. ابدأ واحدة!', 'No active parties. Start one!')}</div>}
      {!create && <div className="grid cols-2">{data?.map((p) => <PartyCard key={p.id} p={p} />)}</div>}
    </>
  );
}

function CreateParty({ search, onCancel }: { search: string; onCancel: () => void }) {
  const t = useT();
  const q = query(search);
  const titleId = q.get('title');
  const matchId = q.get('match');
  const friends = useData<Array<{ id: string; displayName: string; avatarUrl: string | null; online: boolean | null }>>('/api/friends');
  const titleInfo = useData<{ title: { title: string } }>(titleId ? `/api/titles/${enc(titleId)}` : null);
  const [name, setName] = useState('');
  const [type, setType] = useState<PartyType>(matchId ? 'football' : 'movie_night');
  const [visibility, setVisibility] = useState<'friends' | 'invite_only' | 'private'>('friends');
  const [mode, setMode] = useState<'host' | 'democracy'>('host');
  const [memberControl, setMemberControl] = useState(false);
  const [chat, setChat] = useState(true);
  const [when, setWhen] = useState('');
  const [invite, setInvite] = useState<string[]>([]);
  const [voice, setVoice] = useState(false);
  const [busy, setBusy] = useState(false);

  const typeLabels: Record<PartyType, string> = {
    friends: t('مع الأصدقاء', 'Friends'),
    invite_only: t('بالدعوة', 'Invite only'),
    private: t('خاصة', 'Private'),
    scheduled: t('مجدولة', 'Scheduled'),
    football: t('مباراة', 'Football'),
    movie_night: t('ليلة أفلام', 'Movie night'),
    marathon: t('ماراثون', 'Marathon'),
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await post<{ id: string; code: string }>('/api/parties', {
        name: name.trim() || titleInfo.data?.title.title || typeLabels[type],
        type,
        visibility,
        mode,
        memberControl,
        titleId: titleId ?? null,
        matchId: matchId ?? null,
        scheduledAt: when ? new Date(when).toISOString() : null,
        chatEnabled: chat,
        invite,
        guildId: env.guildId,
        createVoiceChannel: voice,
      });
      if (when) {
        toast(t('تمت جدولة الجلسة وإرسال الدعوات', 'Party scheduled and invites sent'), 'ok');
        navigate('/parties');
      } else navigate(`/watch/party?party=${r.id}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ maxWidth: 720, marginBottom: 24 }}>
      <h3>{t('جلسة مشاهدة جديدة', 'New watch party')}</h3>
      {titleInfo.data && <p className="muted small">🎬 {titleInfo.data.title.title}</p>}
      {matchId && <p className="muted small">⚽ {t('مباراة — كل شخص يشاهد البث الرسمي المتاح له، والجلسة للدردشة والتفاعل.', 'Match — everyone watches their own official broadcast; the party is for chat and reactions.')}</p>}
      {!titleId && !matchId && <p className="hint">{t('بدون محتوى محدد: يمكنكم التصويت على ما تشاهدونه داخل الجلسة.', 'No content yet: you can vote on what to watch inside the party.')}</p>}
      <div className="field">
        <label className="label" htmlFor="pn">{t('اسم الجلسة', 'Party name')}</label>
        <input id="pn" className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={titleInfo.data?.title.title ?? t('سهرة الخميس 🍿', 'Thursday night 🍿')} />
      </div>
      <div className="grid cols-2" style={{ gap: 12 }}>
        <div className="field">
          <label className="label">{t('نوع الجلسة', 'Type')}</label>
          <select className="select" value={type} onChange={(e) => setType(e.target.value as PartyType)}>
            {PARTY_TYPES.map((p) => <option key={p} value={p}>{typeLabels[p]}</option>)}
          </select>
        </div>
        <div className="field">
          <label className="label">{t('من يقدر ينضم', 'Who can join')}</label>
          <select className="select" value={visibility} onChange={(e) => setVisibility(e.target.value as typeof visibility)}>
            <option value="friends">{t('كل الأصدقاء', 'All friends')}</option>
            <option value="invite_only">{t('المدعوون فقط', 'Invited only')}</option>
            <option value="private">{t('خاصة (مخفية)', 'Private (hidden)')}</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label className="label">{t('طريقة التحكم', 'Control mode')}</label>
        <div className="choice-grid">
          <button className={`choice ${mode === 'host' ? 'on' : ''}`} onClick={() => setMode('host')}><b>👑 {t('المضيف', 'Host')}</b><small>{t('المضيف (والمساعدون) يتحكمون بالتشغيل', 'Host (and co-hosts) control playback')}</small></button>
          <button className={`choice ${mode === 'democracy' ? 'on' : ''}`} onClick={() => setMode('democracy')}><b>🗳️ {t('ديمقراطي', 'Democracy')}</b><small>{t('الإيقاف للجميع، والتقديم والتخطي بالتصويت', 'Anyone can pause; seeking and skipping go to a vote')}</small></button>
        </div>
      </div>
      {mode === 'host' && <Setting title={t('السماح للأعضاء بالإيقاف/التشغيل', 'Let members play/pause')}><Switch checked={memberControl} onChange={setMemberControl} label="member control" /></Setting>}
      <Setting title={t('الدردشة', 'Chat')} desc={t('الرسائل مؤقتة ولا تُحفظ', 'Messages are ephemeral and not stored')}><Switch checked={chat} onChange={setChat} label="chat" /></Setting>
      {env.guildId && <Setting title={t('إنشاء روم صوتي مؤقت', 'Create a temporary voice room')} desc={t('يُحذف تلقائيًا بعد انتهاء الجلسة', 'Deleted automatically when the party ends')}><Switch checked={voice} onChange={setVoice} label="voice" /></Setting>}
      <div className="field" style={{ marginTop: 12 }}>
        <label className="label" htmlFor="when">{t('موعد لاحق (اختياري)', 'Schedule for later (optional)')}</label>
        <input id="when" className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      </div>
      {friends.data && friends.data.length > 0 && (
        <div className="field">
          <span className="label">{t('ادعُ أصدقاء', 'Invite friends')}</span>
          <div className="chips">
            {friends.data.map((f) => (
              <button key={f.id} className={`chip ${invite.includes(f.id) ? 'on' : ''}`} onClick={() => setInvite(invite.includes(f.id) ? invite.filter((x) => x !== f.id) : [...invite, f.id])}>
                <Avatar name={f.displayName} url={f.avatarUrl} size="sm" /> {f.displayName} {f.online ? '🟢' : ''}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="modal-actions">
        <button className="btn ghost" onClick={onCancel}>{t('إلغاء', 'Cancel')}</button>
        <button className="btn primary" disabled={busy} onClick={() => void submit()} data-testid="create-party">{when ? t('جدولة', 'Schedule') : t('ابدأ الجلسة', 'Start party')}</button>
      </div>
    </div>
  );
}

export async function fetchPartyRecs(id: string) {
  return get<{ items: Array<{ id: string; title: string; images: { poster?: string | null } }> }>(`/api/parties/${id}/recommendations`);
}
