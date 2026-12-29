import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { getDb } from '@/server/db';
import { hasStation } from '@/server/users';
import { Field, Form } from '@/ui/form';
import { firstOwnerAction } from '../actions';

export const metadata = { title: 'Set up the station' };

export default async function Welcome() {
  await connection();
  if (await hasStation(await getDb())) redirect('/login');
  return (
    <main className="page phone">
      <div className="head"><h1>Set up the station</h1><p className="quiet">Start with the owner’s account. The owner adds the manager and the pump operators afterwards.</p></div>
      <div className="card">
        <Form action={firstOwnerAction} submit="Create the owner’s account">
          <Field label="Owner’s name" name="name" autoComplete="name" />
          <Field label="Username" name="username" autoComplete="username" />
          <Field label="Password" name="password" type="password" autoComplete="new-password" hint="At least 8 characters" />
          {process.env.NODE_ENV === 'production' && <Field label="Setup code" name="code" type="password" hint="The SETUP_CODE set on the server" />}
        </Form>
      </div>
    </main>
  );
}
