'use client';

import { useState, useTransition } from 'react';
import { checkClosingAction, saveClosingAction } from '@/app/actions';
import { litres, reading } from '@/domain/numbers';
import type { ReadingCheck } from '@/server/readings';
import { Form } from './form';
import { Code, Warning } from './parts';

type Nozzle = { id: number; name: string; fuel: string; code: string; last: number };

/** Two steps: type the readings, then see them once more, because a saved reading is final (C2) */
export function PumpForm({ pumpId, pump, nozzles }: { pumpId: number; pump: string; nozzles: Nozzle[] }) {
  const [typed, setTyped] = useState<Record<string, string>>({}), [checks, setChecks] = useState<ReadingCheck[] | null>(null);
  const [step, setStep] = useState<'type' | 'check'>('type'), [problem, setProblem] = useState(''), [pending, start] = useTransition();
  const of = (id: number) => checks?.find((c) => c.nozzleId === id);

  const check = () => start(async () => {
    const result = await checkClosingAction(pumpId, typed);
    setProblem(result.error ?? '');
    setChecks(result.checks ?? null);
    if (result.checks?.every((c) => !c.error)) setStep('check');
  });

  if (step === 'check' && checks) {
    return (
      <div className="card">
        <h2>Is this what {pump} shows?</h2>
        {checks.map((c) => (
          <div key={c.nozzleId} className="rule">
            <div className="title"><Code>{c.code}</Code><span className="strong">{c.name}, {c.fuel}</span></div>
            <div className="meter">{reading(c.value!)}</div>
            <div className="quiet">{litres(c.sold!)} L sold since the last close</div>
            {c.warn && <p className="warn" role="alert"><Warning />{c.warn}</p>}
          </div>
        ))}
        <p>You can’t change this after you save it. If you find a typing mistake later, tell the manager.</p>
        <Form action={saveClosingAction} hidden={{ pumpId, ...typed }} submit="Yes, save it" />
        <button type="button" className="button secondary" onClick={() => setStep('type')}>Go back and change it</button>
      </div>
    );
  }
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); check(); }} noValidate>
      {nozzles.map((n) => {
        const key = `nozzle-${n.id}`, error = of(n.id)?.error;
        return (
          <div key={n.id} className="field">
            <label htmlFor={key} className="title"><Code>{n.code}</Code>{n.name}, {n.fuel}</label>
            <input id={key} className="big" inputMode="decimal" autoComplete="off" value={typed[key] ?? ''} aria-invalid={!!error} aria-describedby={`${key}-note`} onChange={(e) => { setTyped({ ...typed, [key]: e.target.value }); setChecks(checks?.filter((c) => c.nozzleId !== n.id) ?? null); }} />
            <span id={`${key}-note`} className="hint">Last reading {reading(n.last)}{error && <span className="error" role="alert"><br />{error}</span>}</span>
          </div>
        );
      })}
      {problem && <p role="alert" className="error">{problem}</p>}
      <button type="submit" className="button primary large" disabled={pending}>{pending ? 'Checking…' : 'Check and save'}</button>
    </form>
  );
}
