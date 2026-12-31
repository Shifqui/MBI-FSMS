'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { SUPPLIER } from '@/domain/defaults';
import { plainDay } from '@/domain/time';
import { Warning } from './parts';

const LONGEST_WAIT = 2 ** 31 - 1;

/** B13: shows up at its time by itself, also on a page that was left open overnight */
export function MessageReminder({ from, due, day, closed }: { from: number; due: boolean; day: string; closed: boolean }) {
  const [on, setOn] = useState(due), path = usePathname();
  useEffect(() => {
    const wait = setTimeout(() => setOn(true), Math.min(LONGEST_WAIT, Math.max(0, from - Date.now())));
    return () => clearTimeout(wait);
  }, [from]);
  if (!on || path === '/reports/message') return null;
  return (
    <p className="warn noprint" role="status"><Warning /><span>{closed ? <>The message to {SUPPLIER} for {plainDay(day)} has not gone out yet. <Link href="/reports/message">Open the message</Link></> : <>{plainDay(day)} is not closed yet, so its message to {SUPPLIER} can’t go out. <Link href="/closing">Open Closing</Link></>}</span></p>
  );
}
