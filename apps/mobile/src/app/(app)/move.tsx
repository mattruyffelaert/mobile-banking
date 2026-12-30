import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useLocalSearchParams, Stack } from 'expo-router';
import { api } from '@/lib/api';
import { formatCents, newIdempotencyKey, parseDollars } from '@/lib/money';
import { useSession } from '@/lib/session';
import { Button, Card, Field, Message, Screen, colors } from '@/components/ui';

// TXN-2, TXN-3, TXN-4, TXN-7
export default function MoveMoney() {
  const params = useLocalSearchParams<{ mode?: string; accountId: string }>();
  const { token } = useSession();
  const [mode, setMode] = useState<'deposit' | 'withdraw'>(params.mode === 'withdraw' ? 'withdraw' : 'deposit');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // One key per intended transaction: a retry after a timeout reuses it, so money moves once.
  const keyRef = useRef(newIdempotencyKey());

  async function submit() {
    setError(null);
    setSuccess(null);
    const parsed = parseDollars(amount);
    if ('error' in parsed) return setError(parsed.error);
    setLoading(true);
    try {
      const res = await api.moveMoney(token!, params.accountId, mode, parsed.cents, keyRef.current, description.trim());
      keyRef.current = newIdempotencyKey();
      setSuccess(`${mode === 'deposit' ? 'Deposited' : 'Withdrew'} ${formatCents(parsed.cents)}. New balance ${formatCents(res.account.balanceCents)}`);
      setAmount('');
      setDescription('');
      setTimeout(() => router.back(), 900);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: mode === 'deposit' ? 'Deposit' : 'Withdraw' }} />
      <View style={{ flexDirection: 'row', backgroundColor: '#E8EEFF', borderRadius: 12, padding: 4 }}>
        {(['deposit', 'withdraw'] as const).map((m) => (
          <Pressable
            key={m}
            onPress={() => {
              setMode(m);
              setError(null);
              setSuccess(null);
            }}
            style={{ flex: 1, paddingVertical: 10, borderRadius: 10, backgroundColor: mode === m ? '#fff' : 'transparent', alignItems: 'center' }}
          >
            <Text style={{ fontWeight: '700', color: mode === m ? colors.primary : colors.muted }}>
              {m === 'deposit' ? 'Deposit' : 'Withdraw'}
            </Text>
          </Pressable>
        ))}
      </View>
      <Card>
        <Field label="Amount (USD)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" testID="amount" />
        <Field label="Note (optional)" value={description} onChangeText={setDescription} maxLength={140} autoCapitalize="sentences" />
        <Message error={error} success={success} />
        <Button title={mode === 'deposit' ? 'Deposit' : 'Withdraw'} onPress={submit} loading={loading} testID="submit-move" />
      </Card>
    </Screen>
  );
}
