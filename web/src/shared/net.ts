import type { ClientMsg, HoverFrame, UpdateFrame } from './protocol';

export interface ConnOptions<V> {
  room: string;
  role: 'tv' | 'pilot';
  name?: string;
  onUpdate(frame: UpdateFrame<V>): void;
  onStatus?(online: boolean): void;
  /** Server refused the connection or a command. */
  onError?(message: string): void;
  onKicked?(): void;
  /** Ephemeral relay frames (TV only), e.g. a pilot's target-hover ping. */
  onHover?(frame: HoverFrame): void;
  /** A clip was saved in the studio (TV only). */
  onAnimation?(model: string): void;
}

const tokenKey = (room: string) => `kaiju-token-${room}`;

/** Auto-reconnecting game socket. Pilots resume their seat with the token stored for this tab. */
export class Conn<V> {
  private ws: WebSocket | null = null;
  private closed = false;
  private retry = 0;
  private fatal = false;
  constructor(private opt: ConnOptions<V>) {
    this.open();
  }

  private open() {
    const { room, role, name } = this.opt;
    const q = new URLSearchParams({ room, role });
    const token = role === 'pilot' ? sessionStorage.getItem(tokenKey(room)) : null;
    if (token) q.set('token', token);
    if (name) q.set('name', name);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
    this.ws = ws;
    let welcomed = false;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'welcome') {
        welcomed = true;
        this.retry = 0;
        if (m.token) sessionStorage.setItem(tokenKey(room), m.token);
        this.opt.onStatus?.(true);
      } else if (m.type === 'update') {
        // Slow-motion capture (scripts/demo.mjs): the page clock runs `__slow`× slower than the
        // server's, so server durations are converted into page time.
        const slow = (window as any).__slow as number | undefined;
        if (slow && m.timer) {
          if (m.timer.remaining_ms != null) m.timer.remaining_ms /= slow;
          m.timer.total_ms /= slow;
          if (m.timer.slides) m.timer.slides = m.timer.slides.map((x: number) => x / slow);
          if (m.timer.climax) m.timer.climax.budget_ms /= slow;
          if (m.timer.scan_ms != null) m.timer.scan_ms /= slow;
          if (m.crew) (m.crew.locked_ms /= slow), m.crew.go_ms != null && (m.crew.go_ms /= slow);
          for (const e of m.events ?? []) if (e.pause_ms) e.pause_ms /= slow;
        }
        this.opt.onUpdate(m);
      } else if (m.type === 'animation') {
        this.opt.onAnimation?.(m.model);
      } else if (m.type === 'hover') {
        this.opt.onHover?.(m);
      } else if (m.type === 'error') {
        // An error before `welcome` means we were never seated: retrying would not help.
        if (!welcomed) this.fatal = true;
        this.opt.onError?.(m.message);
      } else if (m.type === 'kicked') {
        this.fatal = true;
        sessionStorage.removeItem(tokenKey(room));
        this.opt.onKicked?.();
      }
    };
    ws.onclose = () => {
      this.opt.onStatus?.(false);
      if (this.closed || this.fatal) return;
      this.retry = Math.min(this.retry + 1, 6);
      setTimeout(() => this.open(), 250 * 2 ** (this.retry - 1));
    };
  }

  send(msg: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}

export function hasSeat(room: string): boolean {
  return sessionStorage.getItem(tokenKey(room)) !== null;
}
