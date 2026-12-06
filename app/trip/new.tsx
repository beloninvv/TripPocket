import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ModalHeader } from '../../src/components/ModalHeader';
import { TripForm, TripFormValues } from '../../src/components/TripForm';
import { notify } from '../../src/components/feedback';
import { getSetting } from '../../src/repositories/settingsRepo';
import { createTrip } from '../../src/repositories/tripsRepo';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../../src/services/accountGuard';
import { ensureRatesFresh } from '../../src/services/currency';
import { AccountIdentityMismatchError } from '../../src/sync/identity';
import { Colors } from '../../src/theme';
import { useTheme } from '../../src/theme/ThemeProvider';

export default function NewTripScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [defaultCurrency, setDefaultCurrency] = useState('RUB');

  useEffect(() => {
    getSetting('base_currency').then((c) => c && setDefaultCurrency(c));
  }, []);

  async function onSubmit(values: TripFormValues) {
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await createTrip({
        name: values.name,
        baseCurrency: values.baseCurrency,
        budget: values.budget,
        startDate: values.startDate,
        endDate: values.endDate,
      });
      ensureRatesFresh(values.baseCurrency).catch(() => {});
      router.back();
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else {
        notify(t('common.error'), error instanceof Error ? error.message : String(error));
      }
    }
  }

  return (
    <View style={styles.container}>
      <ModalHeader title={t('trips.new')} onClose={() => router.back()} />
      <TripForm
        initial={{
          name: '',
          baseCurrency: defaultCurrency,
          budget: null,
          startDate: null,
          endDate: null,
        }}
        submitLabel={t('common.create')}
        onSubmit={onSubmit}
      />
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
});
