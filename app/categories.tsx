import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useRef, useState } from 'react';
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
import { addSphere, deleteSphere, listSpheres, updateSphere } from '../src/repositories/spheresRepo';
import { confirmAction, notify } from '../src/components/feedback';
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
  const [search, setSearch] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [editor, setEditor] = useState<{ id?: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = spheres.find(s => s.id === group.sphereId);
  const custom = selected?.is_default === 0;
  const normalized = (text: string) => text.trim().normalize('NFC').toLowerCase();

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
    if (busy || !trimmed) return;
    if (visible.some(c => normalized(categoryLabel(c, t)) === normalized(trimmed))) {
      notify(t('categories.duplicate'));
      return;
    }
    setBusy(true);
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
    } finally { setBusy(false); }
  }

  async function saveSphere() {
    if (busy || !editor?.text.trim()) return;
    const trimmed = editor.text.trim();
    if (groups.some(g => g.group.key !== editor.id && normalized(g.label) === normalized(trimmed))) {
      notify(t('categories.duplicate'));
      return;
    }
    setBusy(true);
    const identity = captureWriteIdentity();
    try {
      assertWriteIdentity(identity);
      const id = editor.id ?? await addSphere(trimmed, 'layers-outline');
      if (editor.id) await updateSphere(id, { name: trimmed });
      setEditor(null);
      setName('');
      await reload();
      setGroup({ key: id, sphereId: id, kind: 'expense' });
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function onDelete(cat?: CategoryRow, groupLabel?: string) {
    if (busy || (!cat && !custom)) return;
    const identity = captureWriteIdentity();
    setBusy(true);
    try {
      const label = cat ? categoryLabel(cat, t) : selected!.name;
      if (!await confirmAction({ title: groupLabel, message: t('categories.confirmDelete', { name: label }),
        confirmLabel: t('common.delete'), cancelLabel: t('common.cancel'), destructive: true })) return;
      assertWriteIdentity(identity);
      if (cat) {
        if (!await deleteCategory(cat.id)) return notify(t('categories.inUse'));
      } else {
        if (!await deleteSphere(selected!.id)) return notify(t('categories.sphereInUse'));
        setEditor(null);
        setName('');
        setGroup({ key: 'common', sphereId: null, kind: 'expense' });
      }
      await reload();
    } catch (error) {
      notify(t('common.error'), error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  const query = normalized(search ?? '');
  const results = query ? categories.filter(c => normalized(categoryLabel(c, t)).includes(query)) : visible;
  const sphereLabels = query ? new Map(spheres.map(s => [s.id, t('categories.sphereGroup', { name: s.name })])) : null;

  if (Platform.OS === 'web') return (
    <WebToolPage title={t('settings.categories')} onClose={() => router.back()}>
      <style>{`
        .tp-tools .category-toolbar { display:flex; align-items:center; gap:12px; margin:-5px 0 20px }
        .tp-tools .category-toolbar .tools-intro { margin:0; flex:1; min-width:0; overflow-wrap:anywhere }
        .tp-tools .category-toggle { display:grid; place-items:center; flex:none; margin-left:auto; width:42px; height:42px;
          border-radius:50%; color:var(--accent); background:var(--glass); box-shadow:var(--depth),inset 0 0 0 1px var(--hair) }
        .tp-tools .category-toggle[aria-expanded=true] { background:var(--soft) }
        .tp-tools .category-search { display:flex; align-items:center; flex:1; min-width:0; padding-left:13px;
          background:var(--wash); border:1px solid transparent; border-radius:15px }
        .tp-tools .category-search:focus-within { border-color:var(--accent) }
        .tp-tools .category-search input { flex:1; width:0; min-width:0; height:44px; outline:none; appearance:none; -webkit-appearance:none }
        .tp-tools .category-search input::-webkit-search-cancel-button { display:none }
        .tp-tools .category-search button { display:grid; place-items:center; width:44px; height:44px; flex:none }
        .tp-tools .tools-chips button { font-size:15px; max-width:100%; overflow-wrap:anywhere }
        .tp-tools .tools-chips .new-sphere { background:transparent; color:var(--accent); border:1px dashed var(--accent) }
        .tp-tools .sphere-editor { padding:14px; margin-bottom:18px; border-radius:20px; background:var(--wash) }
        .tp-tools .sphere-editor .tools-add { margin:8px 0 0 }
        .tp-tools .sphere-actions { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap }
        .tp-tools .sphere-actions button,.tp-tools .sphere-edit { color:var(--accent); min-height:44px; font-size:15px }
        .tp-tools .sphere-actions .remove-sphere { color:var(--negative) }
        .tp-tools .sphere-edit { margin-left:auto; flex:none }
        .tp-tools .tools-section-head { flex-wrap:wrap; row-gap:0 }
        .tp-tools .tools-section-head h2 { overflow-wrap:anywhere; min-width:0; max-width:calc(100% - 44px) }
      `}</style>
      <div className="category-toolbar">
        {search === null ? <p className="tools-intro">{t('categories.intro')}</p> :
          <div className="category-search" role="search" id="category-search">
            <input ref={searchInput} type="search" autoFocus autoComplete="off" value={search}
              aria-label={t('categories.search')} placeholder={t('categories.searchHint')}
              onChange={event => setSearch(event.target.value)} />
            {search && <button aria-label={t('expenses.clearSearch')} onClick={() => {
              setSearch(''); searchInput.current?.focus();
            }}>
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </button>}
          </div>}
        <button className="category-toggle" aria-label={t('categories.search')} aria-expanded={search !== null}
          aria-controls={search !== null ? 'category-search' : undefined} onClick={() => setSearch(search === null ? '' : null)}>
          <Ionicons name="search-outline" size={21} color="currentColor" />
        </button>
      </div>
      <div hidden={!!query}>
        <div className="tools-chips" role="group" aria-label={t('add.sphere')}>
          {groups.map(({ label, group: option }) => <button key={option.key} disabled={busy}
            aria-pressed={group.key === option.key} onClick={() => {
              setEditor(null); setName(''); setGroup(option);
            }}>{label}</button>)}
          <button className="new-sphere" disabled={busy} onClick={() => setEditor({ text: '' })}>
            <Ionicons name="add" size={18} color="currentColor" />{t('categories.newSphere')}
          </button>
        </div>
        {editor ? <section className="sphere-editor">
          <label htmlFor="sphere-name">{t('categories.sphereName')}</label>
          <form className="tools-add" onSubmit={event => { event.preventDefault(); void saveSphere(); }}>
            <input id="sphere-name" autoFocus autoComplete="off" disabled={busy} maxLength={200} value={editor.text}
              onChange={event => setEditor({ ...editor, text: event.target.value })} />
            <button type="submit" disabled={busy || !editor.text.trim()} aria-label={t('common.save')}>
              <Ionicons name="checkmark" size={24} color={colors.onPrimary} />
            </button>
          </form>
          <div className="sphere-actions">
            <button disabled={busy} onClick={() => setEditor(null)}>{t('common.cancel')}</button>
            {editor.id && <button className="remove-sphere" disabled={busy}
              onClick={() => void onDelete()}>{t('categories.removeSphere')}</button>}
          </div>
        </section> : <form className="tools-add" onSubmit={(event) => { event.preventDefault(); void onAdd(); }}>
          <input aria-label={t('common.category')} placeholder={t('categories.newCategory')} value={name}
            disabled={busy} maxLength={200} onChange={(event) => setName(event.target.value)} autoComplete="off" />
          <button type="submit" disabled={busy || !name.trim()} aria-label={t('common.add')}>
            <Ionicons name="add" size={24} color={colors.onPrimary} />
          </button>
        </form>}
      </div>
      <div className="tools-section-head" aria-live="polite">
        <h2>{query ? t('categories.allGroups') : groups.find((option) => option.group.key === group.key)?.label}</h2>
        <span className="tools-count">{results.length}</span>
        {!query && custom && !editor && <button className="sphere-edit" disabled={busy}
          onClick={() => setEditor({ id: selected.id, text: selected.name })}>{t('categories.editSphere')}</button>}
      </div>
      {results.length === 0 ? <ToolEmpty icon={query ? 'search-outline' : 'pricetags-outline'}>
        {query ? t('categories.noMatches') : t('common.empty')}
      </ToolEmpty> :
        <div className="tools-list" role="list">
          {results.map((category) => {
            const label = categoryLabel(category, t);
            const groupLabel = !query ? undefined : category.kind === 'income' ? t('common.income')
              : category.sphere_id === null ? t('categories.common') : sphereLabels?.get(category.sphere_id);
            return <div className="tools-item" role="listitem" key={category.id}>
              <ToolIcon name={(category.icon ?? 'pricetag-outline') as keyof typeof Ionicons.glyphMap}
                tone={category.kind === 'income' ? 'positive' : 'accent'} />
              <div className="tools-item-body">
                <span className="tools-item-name">{label}</span>
                {groupLabel && <span className="tools-item-sub">{groupLabel}</span>}
              </div>
              <button className="tools-delete" disabled={busy}
                aria-label={[t('common.delete'), label, groupLabel].filter(Boolean).join(' · ')}
                onClick={() => void onDelete(category, groupLabel)}>
                <Ionicons name="trash-outline" size={18} color="currentColor" />
              </button>
            </div>;
          })}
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
