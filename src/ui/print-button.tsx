'use client';

export const PrintButton = ({ children }: { children: string }) => <button type="button" className="button primary" onClick={() => window.print()}>{children}</button>;
