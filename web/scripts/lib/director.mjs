// A crew member without a phone: joins a room over the socket, for the recorder.
/** A pilot seat driven straight over the socket (no browser). */
export class WsPilot {
  constructor(base, room, name) {
    this.name = name;
    this.seq = -1;
    this.view = null;
    this.errors = 0;
    /** How long it reads the mission brief (ms). */
    this.dropAfter = 1000;
    this.lastError = '';
    this.events = [];
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws?room=${room}&role=pilot&name=${encodeURIComponent(name)}`);
    this.opened = new Promise((res, rej) => {
      this.ws.addEventListener('error', () => rej(new Error(`ws failed for ${name}`)));
      this.ws.addEventListener('message', (m) => {
        const f = JSON.parse(m.data);
        if (f.type === 'update') {
          this.seq = f.seq;
          this.view = f.view;
          this.timer = f.timer;
          this.crew = f.crew;
          this.timerAt = Date.now();
          if (f.recon && !f.recon.drop_ready[f.view.pilot] && !this.asked) (this.asked = true), setTimeout(() => this.send({ type: 'confirm_drop_ready' }), this.dropAfter);
          if (!f.recon) this.asked = false;
          if (f.events?.length) this.events.push(...f.events);
          res();
        } else if (f.type === 'error') {
          this.errors++;
          this.lastError = f.message;
        }
      });
    });
  }
  send(msg) { this.ws.send(JSON.stringify(msg)); }
  async state() { return { seq: this.seq, view: this.view, errors: this.errors }; }
  close() { try { this.ws.close(); } catch {} }
}
