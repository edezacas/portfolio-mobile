import { useEffect, useRef, type ReactNode } from 'react';

/** A panel over the screen, up while it is rendered. It asks to be closed, also with Escape or by touching outside. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    // effects run twice in development, and a dialog cannot be shown again
    if (!ref.current!.open) ref.current!.showModal();
  }, []);

  // closing the dialog itself gives the focus back to the button that opened it
  const close = () => ref.current!.close();

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={label}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && close()}
    >
      <button type="button" className="cross" aria-label="Cerrar" onClick={close}>
        <Cross />
      </button>
      <div className="content">{children}</div>
    </dialog>
  );
}

export function Cross() {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
