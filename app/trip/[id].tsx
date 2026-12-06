import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ModalHeader } from '../../src/components/ModalHeader';
import { TripForm, TripFormValues } from '../../src/components/TripForm';
import { deleteTrip, getTrip, updateTrip } from '../../src/repositories/tripsRepo';
import { reconvertTripExpenses } from '../../src/services/currency';
import { confirmAction, notify } from '../../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { Colors } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function EditTripScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [initial, setInitial] = useState<TripFormValues | null>(null);

  useEffect(() => {
    (async () => {
      if (!id) return;
      const trip = await getTrip(id);
      if (trip) {
        setInitial({
          name: trip.name,
          baseCurrency: trip.base_currency,
          budget: trip.budget,
          startDate: trip.start_date,
          endDate: trip.end_date,
        });
      }
    })();
  }, [id]);

  async function onSubmit(values: TripFormValues) {
    if (!id) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await updateTrip(id, {
        name: values.name,
        baseCurrency: values.baseCurrency,
        budget: values.budget,
        startDate: values.startDate,
        endDate: values.endDate,
      });
      // Сменили базовую валюту — приводим amount_base всех трат к новой базе
      if (initial && values.baseCurrency !== initial.baseCurrency) {
        await reconvertTripExpenses(id, values.baseCurrency);
      }
      router.back();
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else {
        notify(t('common.error'), error instanceof Error ? error.message : String(error));
      }
    }
  }

  async function onDelete() {
    if (!id || !initial) return;
    const ok = await confirmAction({
      title: initial.name,
      message: t('trips.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await deleteTrip(id);
      router.back();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <View style={styles.container}>
      <ModalHeader title={t('common.edit')} onClose={() => router.back()} />
      {!initial ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <TripForm
          initial={initial}
          submitLabel={t('common.save')}
          onSubmit={onSubmit}
          onDelete={onDelete}
        />
      )}
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
