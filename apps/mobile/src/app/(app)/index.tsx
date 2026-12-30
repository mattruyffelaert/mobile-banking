import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { api, type Account, type Transaction } from '@/lib/api';
import { formatCents } from '@/lib/money';
import { useSession } from '@/lib/session';
import { Button, Card, Message, colors, styles as ui } from '@/components/ui';

async function fetchHome(token: string): Promise<{ account: Account | null; transactions: Transaction[] }> {
  const { accounts } = await api.accounts(token);
  const account = accounts[0] ?? null;
  const transactions = account ? (await api.transactions(token, account.id)).transactions : [];
  return { account, transactions };
}

// TXN-1, TXN-8
export default function Home() {
  const { token, user, signOut } = useSession();
  const [account, setAccount] = useState<Account | null>(null);
  const [txns, setTxns] = useState<Transaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Load on mount/sign-in: a screen revealed by a Stack.Protected guard flip
  // mounts without a focus event, so useFocusEffect alone misses the first load.
  const lastLoad = useRef(0);
  const refresh = useCallback(() => {
    if (!token) return Promise.resolve();
    lastLoad.current = Date.now();
    return fetchHome(token).then(
      (data) => {
        setError(null);
        setAccount(data.account);
        setTxns(data.transactions);
      },
      (e: Error & { status?: number }) => {
        if (e.status === 401) signOut();
        else setError(e.message);
      },
    );
  }, [token, signOut]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Reload when returning from the Move money screen; skip the duplicate focus that fires on mount.
  useFocusEffect(
    useCallback(() => {
      if (Date.now() - lastLoad.current > 1000) void refresh();
    }, [refresh]),
  );

  const go = (mode: 'deposit' | 'withdraw') =>
    account && router.push({ pathname: '/move', params: { mode, accountId: account.id } });

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={[ui.inner]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await refresh();
            setRefreshing(false);
          }}
        />
      }
    >
      <Text style={ui.subtitle}>Hello, {user?.displayName ?? 'there'}</Text>
      <View style={s.balanceCard}>
        <Text style={s.balanceLabel}>Checking {account?.maskedNumber ?? ''}</Text>
        <Text style={s.balance} testID="balance">
          {account ? formatCents(account.balanceCents) : '—'}
        </Text>
        <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
          <View style={{ flex: 1 }}>
            <Button title="Deposit" variant="secondary" onPress={() => go('deposit')} testID="go-deposit" />
          </View>
          <View style={{ flex: 1 }}>
            <Button title="Withdraw" variant="secondary" onPress={() => go('withdraw')} testID="go-withdraw" />
          </View>
        </View>
      </View>
      <Message error={error} />
      <Card title="Recent activity">
        {txns.length === 0 ? (
          <Text style={ui.subtitle}>No transactions yet. Make your first deposit.</Text>
        ) : (
          txns.map((t) => (
            <View key={t.id} style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle}>{t.description || (t.type === 'DEPOSIT' ? 'Deposit' : 'Withdrawal')}</Text>
                <Text style={s.rowSub}>{new Date(t.createdAt).toLocaleString()}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={[s.amount, { color: t.type === 'DEPOSIT' ? colors.success : colors.text }]}>
                  {t.type === 'DEPOSIT' ? '+' : '−'}
                  {formatCents(t.amountCents)}
                </Text>
                <Text style={s.rowSub}>Bal {formatCents(t.balanceAfterCents)}</Text>
              </View>
            </View>
          ))
        )}
      </Card>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  balanceCard: { backgroundColor: colors.primary, borderRadius: 20, padding: 22 },
  balanceLabel: { color: '#C7D5FF', fontSize: 14, fontWeight: '600' },
  balance: { color: '#fff', fontSize: 40, fontWeight: '800', marginTop: 6 },
  row: {
    flexDirection: 'row',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowSub: { fontSize: 12, color: colors.muted, marginTop: 2 },
  amount: { fontSize: 15, fontWeight: '700' },
});
