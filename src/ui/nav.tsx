'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function Nav({ pages }: { pages: { href: string; name: string; count: number }[] }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Pages"><ul>
      {pages.map((p) => (
        <li key={p.href}><Link href={p.href} aria-current={path.startsWith(p.href) ? 'page' : undefined}>{p.name}{p.count > 0 && <span className="count" aria-label={`${p.count} waiting`}>{p.count}</span>}</Link></li>
      ))}
    </ul></nav>
  );
}
