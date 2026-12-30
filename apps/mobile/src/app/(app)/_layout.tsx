import { Stack, router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { colors } from '@/components/ui';

export default function AppLayout() {
  return (
    <Stack screenOptions={{ headerTintColor: colors.primary, headerTitleStyle: { color: colors.text } }}>
      <Stack.Screen
        name="index"
        options={{
          title: 'Home',
          headerRight: () => (
            <Pressable onPress={() => router.push('/settings')} hitSlop={10} accessibilityRole="button">
              <Text style={{ color: colors.primary, fontWeight: '600', fontSize: 16 }}>Settings</Text>
            </Pressable>
          ),
        }}
      />
      <Stack.Screen name="move" options={{ title: 'Move money', presentation: 'modal' }} />
      <Stack.Screen name="settings" options={{ title: 'Login settings' }} />
    </Stack>
  );
}
