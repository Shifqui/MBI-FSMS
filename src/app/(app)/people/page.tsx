import { ROLE_NAMES, ROLES } from '@/domain/roles';
import { listUsers } from '@/server/users';
import { Field, Form } from '@/ui/form';
import { Fold } from '@/ui/parts';
import { addUserAction, resetPasswordAction, userActiveAction } from '../../actions';
import { pageCtx } from '../../session';

export const metadata = { title: 'People' };

export default async function People() {
  const ctx = await pageCtx('manageUsers'), users = await listUsers(ctx);
  return (
    <>
      <div className="head"><h1>People</h1><p className="quiet">Everyone signs in with their own account, so each entry has a name on it.</p></div>
      <section className="card">
        <ul className="list">{users.map((u) => (
          <li key={u.id}>
            <div className="line"><span><b>{u.name}</b><br /><span className="quiet">{u.username}</span></span><span>{ROLE_NAMES[u.role]}</span>{!u.active && <span className="tag agreed">Switched off</span>}</div>
            <div className="folds">
              <Fold title="Set a new password" look="link"><Form action={resetPasswordAction} hidden={{ id: u.id }} submit="Save password"><Field label={`New password for ${u.name}`} name="password" type="password" autoComplete="new-password" hint="At least 8 characters" /></Form></Fold>
              {u.id !== ctx.user.id && <Form action={userActiveAction} hidden={{ id: u.id, active: u.active ? 'no' : 'yes' }} submit={u.active ? 'Switch off' : 'Switch on'} look="link" className="" />}
            </div>
          </li>
        ))}</ul>
      </section>
      <section className="card">
        <h2>Add a person</h2>
        <Form action={addUserAction} submit="Add person"><div className="fields">
          <Field label="Name" name="name" /><Field label="Role" name="role" empty="Choose a role" options={ROLES.map((r) => ({ value: r, text: ROLE_NAMES[r] }))} />
          <Field label="Username" name="username" /><Field label="Password" name="password" type="password" autoComplete="new-password" hint="At least 8 characters" />
        </div></Form>
      </section>
    </>
  );
}
