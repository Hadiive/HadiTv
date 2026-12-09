import type { ServerMessage } from '@nexus/shared';

export interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readyState: number;
}

/** Tracks live connections per user and party membership (in-memory; single instance). */
export class RealtimeHub {
  private byUser = new Map<string, Set<Socket>>();
  private parties = new Map<string, Map<string, Set<Socket>>>();

  add(userId: string, sock: Socket) {
    let set = this.byUser.get(userId);
    if (!set) this.byUser.set(userId, (set = new Set()));
    set.add(sock);
  }

  remove(userId: string, sock: Socket): string[] {
    this.byUser.get(userId)?.delete(sock);
    if (this.byUser.get(userId)?.size === 0) this.byUser.delete(userId);
    const left: string[] = [];
    for (const [partyId, members] of this.parties) {
      const socks = members.get(userId);
      if (socks?.delete(sock) && socks.size === 0) {
        members.delete(userId);
        left.push(partyId);
      }
    }
    return left;
  }

  joinParty(partyId: string, userId: string, sock: Socket) {
    let members = this.parties.get(partyId);
    if (!members) this.parties.set(partyId, (members = new Map()));
    let socks = members.get(userId);
    if (!socks) members.set(userId, (socks = new Set()));
    socks.add(sock);
  }

  leaveParty(partyId: string, userId: string, sock?: Socket) {
    const members = this.parties.get(partyId);
    if (!members) return;
    if (sock) members.get(userId)?.delete(sock);
    if (!sock || members.get(userId)?.size === 0) members.delete(userId);
    if (members.size === 0) this.parties.delete(partyId);
  }

  partyConnected(partyId: string): string[] {
    return [...(this.parties.get(partyId)?.keys() ?? [])];
  }

  isConnected(partyId: string, userId: string) {
    return (this.parties.get(partyId)?.get(userId)?.size ?? 0) > 0;
  }

  online(): string[] {
    return [...this.byUser.keys()];
  }

  connectionCount() {
    let n = 0;
    for (const s of this.byUser.values()) n += s.size;
    return n;
  }

  private sendRaw(sock: Socket, data: string) {
    if (sock.readyState === 1) {
      try {
        sock.send(data);
      } catch {
        /* socket died mid-send */
      }
    }
  }

  send(sock: Socket, msg: ServerMessage) {
    this.sendRaw(sock, JSON.stringify(msg));
  }

  sendToUser(userId: string, msg: ServerMessage) {
    const data = JSON.stringify(msg);
    for (const s of this.byUser.get(userId) ?? []) this.sendRaw(s, data);
  }

  broadcastParty(partyId: string, msg: ServerMessage, exceptUser?: string) {
    const data = JSON.stringify(msg);
    for (const [uid, socks] of this.parties.get(partyId) ?? []) {
      if (uid === exceptUser) continue;
      for (const s of socks) this.sendRaw(s, data);
    }
  }

  kickFromParty(partyId: string, userId: string) {
    const socks = this.parties.get(partyId)?.get(userId);
    for (const s of socks ?? []) this.send(s, { t: 'party.kicked', partyId });
    this.leaveParty(partyId, userId);
  }
}
