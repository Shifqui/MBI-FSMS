import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { getDb } from '@/server/db';
import { hasStation } from '@/server/users';
import { Field, Form } from '@/ui/form';
import { signInAction } from '../actions';

export const metadata = { title: 'Sign in' };

export default async function Login() {
  await connection();
  if (!(await hasStation(await getDb()))) redirect('/welcome');
  return (
    <main className="page phone">
      <h1>Sign in</h1>
      <div className="card">
        <Form action={signInAction} submit="Sign in">
          <Field label="Username" name="username" autoComplete="username" />
          <Field label="Password" name="password" type="password" autoComplete="current-password" />
        </Form>
      </div>
      <p className="quiet">Forgot your password? The station owner can set a new one for you.</p>
    </main>
  );
}
