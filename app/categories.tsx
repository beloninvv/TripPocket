import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ModalHeader } from '../src/components/ModalHeader';
import { TextField } from '../src/components/TextField';
import { ToolEmpty, ToolIcon, WebToolPage } from '../src/components/WebToolsUI';
import type { CategoryRow, SphereRow } from '../src/db/types';
import { categoryLabel } from '../src/lib/category';
import {
  addCategory,
  deleteCategory,
  listCategories,
} from '../src/repositories/categoriesRepo';
import { listSpheres } from '../src/repositories/spheresRepo';
import { categoryHasTransactions } from '../src/repositories/transactionsRepo';
import { notify } from '../src/components/feedback';
import {
  assertWriteIdentity,
  captureWriteIdentity,
} from '../src/services/accountGuard';
import { Colors, fontSize, fontWeight, radius, spacing } from '../src/theme';
import { useTheme } from '../src/theme/ThemeProvider';

// Вкладки: общие расходные, по сферам, доходные
type Group = { key: string; sphereId: string | null; kind: 'expense' | 'income' };

export default function CategoriesScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [spheres, setSpheres] = useState<SphereRow[]>([]);
  const [group, setGroup] = useState<Group>({ key: 'common', sphereId: null, kind: 'expense' });
  const [name, setName] = useState('');

  const reload = useCallback(async () => {
    setCategories(await listCategories());
    setSpheres(await listSpheres());
  }, []);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const groups: { label: string; group: Group }[] = useMemo(
    () => [
      { label: t('categories.common'), group: { key: 'common', sphereId: null, kind: 'expense' } },
      ...spheres.map((s) => ({
        label: s.name,
        group: { key: s.id, sphereId: s.id, kind: 'expense' as const },
      })),
      { label: t('common.income'), group: { key: 'income', sphereId: null, kind: 'income' } },
    ],
    [spheres, t]
  );

  const visible = useMemo(
    () =>
      categories.filter((c) =>
        group.kind === 'income'
          ? c.kind === 'income'
          : c.kind === 'expense' && c.sphere_id === group.sphereId
      ),
    [categories, group]
  );

  async function onAdd() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      await addCategory(trimmed, {
        icon: group.kind === 'income' ? 'cash-outline' : 'pricetag-outline',
        kind: group.kind,
        sphereId: group.kind === 'income' ? null : group.sphereId,
      });
      setName('');
      await reload();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  async function onDelete(cat: CategoryRow) {
    try {
      if (await categoryHasTransactions(cat.id)) {
        notify(t('categories.inUse'));
        return;
      }
      const identity = captureWriteIdentity();
      assertWriteIdentity(identity);
      await deleteCategory(cat.id);
      await reload();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  }

  if (Platform.OS === 'web') return (
    <WebToolPage title={t('settings.categories')} onClose={() => router.back()}>
      <p className="tools-intro">{t('categories.intro')}</p>
      <div className="tools-chips" role="group" aria-label={t('add.sphere')}>
        {groups.map(({ label, group: option }) => <button key={option.key}
          aria-pressed={group.key === option.key} onClick={() => setGroup(option)}>{label}</button>)}
      </div>
      <form className="tools-add" onSubmit={(event) => { event.preventDefault(); void onAdd(); }}>
        <input aria-label={t('common.category')} placeholder={t('common.category')} value={name}
          onChange={(event) => setName(event.target.value)} autoComplete="off" />
        <button type="submit" disabled={!name.trim()} aria-label={t('common.add')}>
          <Ionicons name="add" size={24} color={colors.onPrimary} />
        </button>
      </form>
      <div className="tools-section-head">
        <h2>{groups.find((option) => option.group.key === group.key)?.label}</h2>
        <span className="tools-count">{visible.length}</span>
      </div>
      {visible.length === 0 ? <ToolEmpty icon="pricetags-outline">{t('common.empty')}</ToolEmpty> :
        <div className="tools-list" role="list">
          {visible.map((category) => <div className="tools-item" role="listitem" key={category.id}>
            <ToolIcon name={(category.icon ?? 'pricetag-outline') as keyof typeof Ionicons.glyphMap}
              tone={group.kind === 'income' ? 'positive' : 'accent'} />
            <div className="tools-item-body"><span className="tools-item-name">{categoryLabel(category, t)}</span></div>
            <button className="tools-delete" aria-label={`${t('common.delete')} · ${categoryLabel(category, t)}`}
              onClick={() => void onDelete(category)}>
              <Ionicons name="trash-outline" size={18} color="currentColor" />
            </button>
          </div>)}
        </div>}
    </WebToolPage>
  );

  return (
    <View style={styles.container}>
      <ModalHeader title={t('settings.categories')} onClose={() => router.back()} />

      <View style={styles.groupWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.groupRow}
        >
          {groups.map(({ label, group: g }) => (
            <Pressable
              key={g.key}
              style={[styles.groupChip, group.key === g.key && styles.groupChipActive]}
              onPress={() => setGroup(g)}
            >
              <Text style={[styles.groupText, group.key === g.key && styles.groupTextActive]}>
                {label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>

      <View style={styles.addRow}>
        <View style={styles.addField}>
          <TextField
            placeholder={t('common.category')}
            value={name}
            onChangeText={setName}
            onSubmitEditing={onAdd}
            returnKeyType="done"
          />
        </View>
        <Pressable style={styles.addBtn} onPress={onAdd}>
          <Ionicons name="add" size={24} color={colors.onPrimary} />
        </Pressable>
      </View>

      <FlatList
        data={visible}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.empty}>{t('common.empty')}</Text>}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Ionicons
              name={(item.icon ?? 'pricetag-outline') as keyof typeof Ionicons.glyphMap}
              size={20}
              color={colors.textMuted}
            />
            <Text style={styles.rowName}>{categoryLabel(item, t)}</Text>
            <Pressable hitSlop={10} onPress={() => onDelete(item)}>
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
  groupWrap: { paddingBottom: spacing.md },
  groupRow: { gap: spacing.sm, paddingHorizontal: spacing.lg },
  groupChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  groupChipActive: { backgroundColor: colors.primaryMuted, borderColor: colors.primary },
  groupText: { fontSize: fontSize.sm, color: colors.textMuted },
  groupTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
  addRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'flex-end',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  addField: { flex: 1 },
  addBtn: {
    width: 50,
    height: 50,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xl },
  empty: { textAlign: 'center', color: colors.textFaint, marginTop: spacing.xl },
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
  rowName: { flex: 1, fontSize: fontSize.md, color: colors.text },
});
