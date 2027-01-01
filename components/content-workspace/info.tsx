import type {ReactNode} from 'react';

// One quiet "i" per card: explanation is opt-in so the page stays numbers and buttons.
export function Info({label = 'About this', children}: {label?: string; children: ReactNode}) {
  return (
    <details className="cw-info">
      <summary aria-label={label} title={label}>i</summary>
      <div className="cw-info-body">{children}</div>
    </details>
  );
}
