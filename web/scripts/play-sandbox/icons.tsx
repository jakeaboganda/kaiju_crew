// Contact sheet for the cockpit icon set: every glyph at 16 / 20 / 28 px on the dark panel colour and on card paper.
import { render } from 'preact';
import { ICON_NAMES, Icon } from '../../src/play/icons';
import '../../src/play/play.css';

function Sheet({ bg, fg }: { bg: string; fg: string }) {
  return (
    <div style={{ background: bg, color: fg, padding: '8px', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px 4px' }}>
      {ICON_NAMES.map((n) => (
        <div key={n} style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '8px' }}>
          <Icon name={n} size={16} />
          <Icon name={n} size={20} />
          <Icon name={n} size={28} color={bg === '#f4ecd6' ? '#ff4d5e' : undefined} />
          <span style={{ overflow: 'hidden' }}>{n}</span>
        </div>
      ))}
    </div>
  );
}

document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
render(
  <div style={{ height: 'auto' }}>
    <Sheet bg="#24324f" fg="#ffd91a" />
    <Sheet bg="#f4ecd6" fg="#3fc8ff" />
  </div>,
  document.getElementById('app')!,
);
