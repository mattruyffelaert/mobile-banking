import { useState } from 'react';
import { Text } from 'react-native';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, Card, Field, Message, Screen, styles } from '@/components/ui';

type Status = { error?: string | null; success?: string | null; loading?: boolean };

function useAction() {
  const [status, setStatus] = useState<Status>({});
  const run = async (fn: () => Promise<string>) => {
    setStatus({ loading: true });
    try {
      setStatus({ success: await fn() });
    } catch (e) {
      setStatus({ error: (e as Error).message });
    }
  };
  return [status, run] as const;
}

// SET-1 .. SET-6
export default function Settings() {
  const { token, user, updateSession, signOut } = useSession();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [profile, runProfile] = useAction();

  const [newEmail, setNewEmail] = useState('');
  const [emailPw, setEmailPw] = useState('');
  const [emailStatus, runEmail] = useAction();

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwStatus, runPw] = useAction();

  return (
    <Screen>
      <Card title="Profile">
        <Field label="Display name" value={displayName} onChangeText={setDisplayName} autoCapitalize="words" maxLength={50} />
        <Message {...profile} />
        <Button
          title="Save name"
          loading={profile.loading}
          onPress={() =>
            runProfile(async () => {
              const { user: u } = await api.updateProfile(token!, displayName);
              updateSession({ user: u });
              return 'Name updated';
            })
          }
        />
      </Card>

      <Card title="Login email">
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>Current: {user?.email}</Text>
        <Field label="New email" value={newEmail} onChangeText={setNewEmail} keyboardType="email-address" />
        <Field label="Current password" value={emailPw} onChangeText={setEmailPw} secureTextEntry />
        <Message {...emailStatus} />
        <Button
          title="Change email"
          loading={emailStatus.loading}
          onPress={() =>
            runEmail(async () => {
              const { user: u } = await api.changeEmail(token!, newEmail, emailPw);
              updateSession({ user: u });
              setNewEmail('');
              setEmailPw('');
              return `Email changed to ${u.email}`;
            })
          }
        />
      </Card>

      <Card title="Password">
        <Field label="Current password" value={currentPw} onChangeText={setCurrentPw} secureTextEntry />
        <Field label="New password" value={newPw} onChangeText={setNewPw} secureTextEntry autoComplete="new-password" />
        <Field label="Confirm new password" value={confirmPw} onChangeText={setConfirmPw} secureTextEntry />
        <Message {...pwStatus} />
        <Button
          title="Change password"
          loading={pwStatus.loading}
          onPress={() =>
            runPw(async () => {
              if (newPw !== confirmPw) throw new Error('New passwords do not match');
              const s = await api.changePassword(token!, currentPw, newPw);
              updateSession({ token: s.token, user: s.user });
              setCurrentPw('');
              setNewPw('');
              setConfirmPw('');
              return 'Password changed. Other devices have been signed out.';
            })
          }
        />
      </Card>

      <Button title="Log out" variant="danger" onPress={signOut} />
    </Screen>
  );
}
