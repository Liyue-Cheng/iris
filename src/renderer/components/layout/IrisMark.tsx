import irisMark from '../../../../build/icon.png?url';

export function IrisMark({ className }: { className?: string }): JSX.Element {
  return <img src={irisMark} className={className} alt="" aria-hidden="true" />;
}
