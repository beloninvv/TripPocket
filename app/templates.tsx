import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button } from '../src/components/Button';
import { CategoryPicker } from '../src/components/CategoryPicker';
import { CurrencyPicker } from '../src/components/CurrencyPicker';
import { ModalHeader } from '../src/components/ModalHeader';
import { TextField } from '../src/components/TextField';
import { ToolCurrency, ToolEmpty, ToolField, ToolIcon, WebToolPage } from '../src/components/WebToolsUI';
import { confirmAction, notify } from '../src/components/feedback';
import { useCategories, useTemplates } from '../src/hooks/data';
import { optionalAmount } from '../src/lib/calc';
import { categoryLabel } from '../src/lib/category';
import { formatAmount } from '../src/lib/currencies';
import { addTemplate, deleteTemplate } from '../src/repositories/templatesRepo';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../src/services/accountGuard';
import { AccountIdentityMismatchError } from '../src/sync/identity';
import { Colors, fontSize, fontWeight, radius, spacing } from '../src/theme';
import { useTheme } from '../src/theme/ThemeProvider';

export default function TemplatesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { categories } = useCategories();
  const { templates, reload } = useTemplates();

  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const parsedAmount = optionalAmount(amount);
  const canAdd = name.trim().length > 0 && !!categoryId && !parsedAmount.invalid;

  async function onAdd() {
    if (!canAdd || !categoryId) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await addTemplate({
        name,
        amount: parsedAmount.value,
        currency: currency || null,
        categoryId,
        note: note.trim() || null,
      });
      setName('');
      setAmount('');
      setNote('');
      await reload();
    } catch (error) {
      if (error instanceof AccountIdentityMismatchError) {
        notify(t('account.changedDuringSave'));
      } else {
        notify(t('common.error'), error instanceof Error ? error.message : String(error));
      }
    }
  }

  async function onDelete(id: string) {
    const ok = await confirmAction({
      message: t('templates.deleteConfirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await deleteTemplate(id);
      await reload();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  function catName(id: string): string {
    const c = categories.find((x) => x.id === id);
    return c ? categoryLabel(c, t) : '';
  }

  if (Platform.OS === 'web') return (
    <WebToolPage title={t('templates.title')} onClose={() => router.back()}>
      <p className="tools-intro">{t('templates.intro')}</p>
      <form className="tools-card" onSubmit={(event) => { event.preventDefault(); void onAdd(); }}>
        <div className="tools-form-title">
          <ToolIcon name="copy-outline" />
          <h2>{t('templates.new')}</h2>
        </div>
        <ToolField label={t('templates.name')} placeholder={t('templates.namePlaceholder')}
          value={name} onChange={setName} />
        <ToolField label={`${t('common.amount')} (${t('templates.optional')})`} placeholder="0"
          value={amount} onChange={setAmount} numeric
          error={parsedAmount.invalid ? t('common.optionalAmountError') : undefined} />
        <ToolCurrency label={t('common.currency')} value={currency} onChange={setCurrency} />
        <div className="tools-field-group" role="group" aria-label={t('common.category')}>
          <span className="tools-label">{t('common.category')}</span>
          <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId} />
        </div>
        <ToolField label={`${t('common.note')} (${t('templates.optional')})`} value={note} onChange={setNote} />
        <button className="tools-primary" type="submit" disabled={!canAdd}>{t('common.add')}</button>
      </form>
      <div className="tools-section-head">
        <h2>{t('templates.saved')}</h2><span className="tools-count">{templates.length}</span>
      </div>
      {templates.length === 0 ? <ToolEmpty icon="copy-outline">{t('templates.empty')}</ToolEmpty> :
        <div className="tools-list" role="list">
          {templates.map((template) => <div className="tools-item" role="listitem" key={template.id}>
            <ToolIcon name={(categories.find((category) => category.id === template.category_id)?.icon ?? 'copy-outline') as keyof typeof Ionicons.glyphMap} />
            <div className="tools-item-body">
              <span className="tools-item-name">{template.name}</span>
              <span className="tools-item-sub">{catName(template.category_id)}</span>
              {template.amount != null && <span className="tools-item-amount">
                {formatAmount(template.amount, template.currency ?? '')}
              </span>}
              {template.note && <span className="tools-item-sub">{template.note}</span>}
            </div>
            <button className="tools-delete" aria-label={`${t('common.delete')} · ${template.name}`}
              onClick={() => void onDelete(template.id)}>
              <Ionicons name="trash-outline" size={18} color="currentColor" />
            </button>
          </div>)}
        </div>}
    </WebToolPage>
  );

  return (
    <View style={styles.container}>
      <ModalHeader title={t('templates.title')} onClose={() => router.back()} />

      <FlatList
        data={templates}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.form}>
            <TextField
              label={t('templates.name')}
              placeholder={t('templates.namePlaceholder')}
              value={name}
              onChangeText={setName}
            />
            <TextField
              label={`${t('common.amount')} (${t('templates.optional')})`}
              placeholder="0"
              value={amount}
              onChangeText={setAmount}
              error={parsedAmount.invalid ? t('common.optionalAmountError') : undefined}
              keyboardType="numbers-and-punctuation"
            />
            <View style={styles.field}>
              <Text style={styles.label}>{t('common.currency')}</Text>
              <CurrencyPicker value={currency} onChange={setCurrency} />
            </View>
            <View style={styles.field}>
              <Text style={styles.label}>{t('common.category')}</Text>
              <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId} />
            </View>
            <TextField
              label={`${t('common.note')} (${t('templates.optional')})`}
              value={note}
              onChangeText={setNote}
            />
            <Button title={t('common.add')} onPress={onAdd} disabled={!canAdd} />
            {templates.length > 0 ? (
              <Text style={styles.listLabel}>{t('templates.saved')}</Text>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={styles.rowBody}>
              <Text style={styles.rowName}>{item.name}</Text>
              <Text style={styles.rowSub}>
                {catName(item.category_id)}
                {item.amount != null
                  ? ` · ${formatAmount(item.amount, item.currency ?? '')}`
                  : ''}
              </Text>
            </View>
            <Pressable
              hitSlop={10}
              onPress={() => void onDelete(item.id)}
              accessibilityRole="button"
              accessibilityLabel={t('common.delete')}
            >
              <Ionicons name="trash-outline" size={20} color={colors.danger} />
            </Pressable>
          </View>
        )}
      />
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  list: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl },
  form: { gap: spacing.lg, marginBottom: spacing.md },
  field: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, color: colors.textMuted },
  listLabel: {
    fontSize: fontSize.sm,
    color: colors.textMuted,
    marginTop: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  rowBody: { flex: 1, gap: 2 },
  rowName: { fontSize: fontSize.md, fontWeight: fontWeight.semibold, color: colors.text },
  rowSub: { fontSize: fontSize.xs, color: colors.textMuted },
});
