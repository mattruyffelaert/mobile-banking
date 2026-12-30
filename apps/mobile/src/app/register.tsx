import { useState } from 'react';
import { Text } from 'react-native';
import { useSession } from '@/lib/session';
import { Button, Card, Field, Message, Screen, styles } from '@/components/ui';

// AUTH-1, AUTH-2, AUTH-3
export default function Register() {
  const { register } = useSession();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit() {
    setError(null);
    setLoading(true);
    try {
      await register(email, password, displayName.trim() || undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <Card>
        <Field label="Name (optional)" value={displayName} onChangeText={setDisplayName} autoCapitalize="words" />
        <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" />
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" />
        <Text style={[styles.subtitle, { fontSize: 13 }]}>8+ characters with at least one letter and one digit.</Text>
        <Message error={error} />
        <Button title="Create account" onPress={submit} loading={loading} testID="register" />
      </Card>
    </Screen>
  );
}
