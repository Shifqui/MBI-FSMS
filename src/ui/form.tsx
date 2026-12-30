'use client';

import { createContext, startTransition, useActionState, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { FormState } from '@/app/actions';

const Notice = createContext<(text: string) => void>(() => {});
const Errors = createContext<Record<string, string>>({});

/** Shows what the last saved form did, above the page, because the form itself is often gone by then */
export function NoticeArea({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  return (
    <Notice value={setText}>
      <div role="status" className={text ? 'notice' : undefined}>{text}</div>
      {children}
    </Notice>
  );
}

type Props = {
  action: (state: FormState, data: FormData) => Promise<FormState>;
  hidden?: Record<string, string | number>;
  submit: string;
  look?: 'primary' | 'secondary' | 'link' | 'danger';
  /** Extra buttons that send the same form with another value: name, value, text */
  other?: { name: string; value: string; text: string; submitValue: string };
  className?: string;
  children?: ReactNode;
};

export function Form({ action, hidden = {}, submit, look = 'primary', other, className = 'form', children }: Props) {
  const notify = useContext(Notice), router = useRouter(), form = useRef<HTMLFormElement>(null);
  // The message and the next page are handled here, not in an effect: a saved form is often gone before an effect runs
  const [state, dispatch, pending] = useActionState(async (old: FormState, data: FormData) => {
    const result = await action(old, data);
    if (result && !result.error) {
      notify(result.ok ?? '');
      if (result.next) router.push(result.next);
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return result ?? {};
  }, {});

  useEffect(() => {
    if (!state.at) return;
    if (state.error) return form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    form.current?.reset();
    form.current?.closest('details')?.removeAttribute('open');
  }, [state]);

  // React clears a form after its action, also when the server refuses it. Sending it this way keeps what was typed.
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => dispatch(data));
  };

  return (
    <form ref={form} action={dispatch} onSubmit={send} className={className} noValidate>
      {Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <Errors value={state.fields ?? {}}>{children}</Errors>
      {state.error && <p role="alert" className="error">{state.error}</p>}
      <div className="buttons">
        <button type="submit" className={`button ${look}`} disabled={pending} {...(other ? { name: other.name, value: other.submitValue } : {})}>{pending ? 'Saving…' : submit}</button>
        {other && <button type="submit" className="button secondary" disabled={pending} name={other.name} value={other.value}>{other.text}</button>}
      </div>
    </form>
  );
}

type FieldProps = {
  label: string; name: string; type?: string; value?: string | number; hint?: string; numeric?: boolean; autoComplete?: string; big?: boolean;
  options?: { value: string | number; text: string }[]; empty?: string; onChange?: (value: string) => void; max?: string; error?: string; /** More than one line */ rows?: number;
};

export function Field({ label, name, type = 'text', value, hint, numeric, autoComplete = 'off', big, options, empty, onChange, max, error: given, rows }: FieldProps) {
  const id = useId(), error = useContext(Errors)[name] ?? given;
  const shared = { id, name, defaultValue: value ?? '', 'aria-invalid': !!error, 'aria-describedby': error || hint ? `${id}-note` : undefined, onChange: onChange && ((e: { target: { value: string } }) => onChange(e.target.value)) };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {options
        ? <select {...shared}>{empty && <option value="">{empty}</option>}{options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}</select>
        : rows ? <textarea {...shared} rows={rows} /> : <input {...shared} type={type} max={max} inputMode={numeric ? 'decimal' : undefined} autoComplete={autoComplete} className={big ? 'big' : undefined} />}
      {(error || hint) && <span id={`${id}-note`} className={error ? 'error' : 'hint'}>{error || hint}</span>}
    </div>
  );
}

/** One tick box on its own */
export const Tick = ({ name, on, children }: { name: string; on?: boolean; children: ReactNode }) => <div className="checks"><label><input type="checkbox" name={name} defaultChecked={on} /><span>{children}</span></label></div>;

/** A choice without a visible label, for a table whose row and column already say what it is */
export function Choice({ label, name, value, options, empty }: { label: string; name: string; value?: string | number; options: { value: string | number; text: string }[]; empty: string }) {
  const error = useContext(Errors)[name];
  return <select aria-label={label} name={name} defaultValue={value ?? ''} aria-invalid={!!error} title={error}><option value="">{empty}</option>{options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}</select>;
}

/** A group of tick boxes. Each one sends its own name; an error for the group comes back under the name of the group. */
export function Checks({ label, name, items }: { label: string; name: string; items: { name: string; text: string; hint?: string; on?: boolean }[] }) {
  const id = useId(), error = useContext(Errors)[name];
  return (
    <fieldset className="checks" aria-describedby={error ? `${id}-note` : undefined}>
      <legend>{label}</legend>
      {items.map((x) => <label key={x.name}><input type="checkbox" name={x.name} defaultChecked={x.on} aria-invalid={!!error} /><span>{x.text}{x.hint && <span className="quiet">{x.hint}</span>}</span></label>)}
      {error && <span id={`${id}-note`} className="error">{error}</span>}
    </fieldset>
  );
}
