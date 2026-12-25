import { Ionicons } from '@expo/vector-icons';
import { useMemo } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { WebTrips } from '../../src/components/WebTrips';
import { Screen } from '../../src/components/Screen';
import { useActiveTrip, useTrips } from '../../src/hooks/data';
import { formatAmount } from '../../src/lib/currencies';
import { setActiveTrip } from '../../src/repositories/tripsRepo';
import { Colors, fontSize, fontWeight, radius, spacing } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function TripsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { trips, loading, reload } = useTrips();
  const { trip: active, reload: reloadActive } = useActiveTrip();

  // Тап по активной поездке снимает выбор — в «Добавить» пропадает тумблер поездки
  async function makeActive(id: string) {
    await setActiveTrip(active?.id === id ? '' : id);
    await Promise.all([reload(), reloadActive()]);
  }

  if (Platform.OS === 'web') {
    return <WebTrips trips={trips} active={active} loading={loading} onToggle={makeActive} />;
  }

  return (
    <Screen title={t('trips.title')}>
      <FlatList
        data={trips}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          active ? <Text style={styles.hint}>{t('trips.deselectHint')}</Text> : undefined
        }
        ListEmptyComponent={<Text style={styles.empty}>{t('trips.empty')}</Text>}
        renderItem={({ item }) => {
          const isActive = active?.id === item.id;
          return (
            <Pressable
              style={[styles.card, isActive && styles.cardActive]}
              onPress={() => makeActive(item.id)}
              onLongPress={() => router.push(`/trip/${item.id}`)}
            >
              <View style={styles.cardTop}>
                <Text style={styles.name}>{item.name}</Text>
                <View style={styles.cardTopRight}>
                  {isActive ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{t('trips.active')}</Text>
                    </View>
                  ) : null}
                  <Pressable accessibilityRole="button" accessibilityLabel={`${t('common.edit')}: ${item.name}`} hitSlop={10} onPress={() => router.push(`/trip/${item.id}`)}>
                    <Ionicons name="create-outline" size={20} color={colors.textMuted} />
                  </Pressable>
                </View>
              </View>
              <View style={styles.cardMeta}>
                <Text style={styles.meta}>{item.base_currency}</Text>
                {item.budget != null ? (
                  <Text style={styles.meta}>
                    {t('trips.budget')}: {formatAmount(item.budget, item.base_currency)}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />

      <Pressable accessibilityRole="button" accessibilityLabel={t('trips.new')} style={styles.fab} onPress={() => router.push('/trip/new')}>
        <Ionicons name="add" size={28} color={colors.onPrimary} />
      </Pressable>
    </Screen>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  list: { padding: spacing.lg, gap: spacing.md, paddingBottom: 96 },
  hint: {
    color: colors.textFaint,
    fontSize: fontSize.sm,
    marginBottom: spacing.xs,
  },
  empty: {
    textAlign: 'center',
    color: colors.textFaint,
    fontSize: fontSize.md,
    marginTop: spacing.xxl,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  cardActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryMuted,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  name: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    color: colors.text,
    flexShrink: 1,
  },
  badge: {
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  badgeText: {
    color: colors.onPrimary,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
  },
  cardMeta: {
    flexDirection: 'row',
    gap: spacing.lg,
  },
  meta: { fontSize: fontSize.sm, color: colors.textMuted },
  fab: {
    position: 'absolute',
    right: spacing.lg,
    bottom: spacing.lg,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
});
