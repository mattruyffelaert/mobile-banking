import { useState } from 'react';
import { Text, View } from 'react-native';
import { Link } from 'expo-router';
import { useSession } from '@/lib/session';
import { Button, Card, Field, Message, Screen, colors, styles } from '@/components/ui';

// AUTH-4, AUTH-5, AUTH-6
export default function SignIn() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit() {
    setError(null);
    if (!email || !password) return setError('Enter your email and password');
    setLoading(true);
    try {
      await signIn(email, password);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <View style={{ marginTop: 60, marginBottom: 8 }}>
        <Text style={[styles.title, { color: colors.primary }]}>MobileBank</Text>
        <Text style={styles.subtitle}>Sign in to manage your money</Text>
      </View>
      <Card>
        <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" placeholder="you@example.com" />
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" placeholder="••••••••" onSubmitEditing={submit} />
        <Message error={error} />
        <Button title="Sign in" onPress={submit} loading={loading} testID="sign-in" />
      </Card>
      <Link href="/register" style={{ textAlign: 'center', color: colors.primary, fontWeight: '600' }}>
        New here? Create an account
      </Link>
    </Screen>
  );
}
