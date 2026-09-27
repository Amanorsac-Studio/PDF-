import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DocumentRecord } from '../lib/types';
import { Theme } from '../theme/theme';

interface Props {
  theme: Theme;
  document: DocumentRecord;
  onPress: () => void;
  onShare: () => void;
  onDelete: () => void;
  onRename: () => void;
}

export default function DocumentRow({ theme, document, onPress, onShare, onDelete, onRename }: Props) {
  return (
    <Pressable
      style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
      onPress={onPress}
    >
      <Image source={{ uri: document.thumbnailUri }} style={styles.thumb} resizeMode="cover" />
      <View style={styles.body}>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
          {document.title}
        </Text>
        <Text style={[styles.meta, { color: theme.textMuted }]}>
          {document.pageCount} page{document.pageCount === 1 ? '' : 's'} · {formatBytes(document.fileSizeBytes)}
        </Text>
        <Text style={[styles.date, { color: theme.textMuted }]}>{formatDate(document.createdAt)}</Text>
      </View>
      <View style={styles.actions}>
        <Pressable onPress={onShare} style={[styles.iconButton, { backgroundColor: theme.surfaceAlt }]}>
          <Ionicons name="share-outline" size={18} color={theme.text} />
        </Pressable>
        <Pressable onPress={onDelete} style={[styles.iconButton, { backgroundColor: theme.dangerSoft }]}>
          <Ionicons name="trash-outline" size={18} color={theme.danger} />
        </Pressable>
        <Pressable onPress={onRename} style={styles.iconButton}>
          <Ionicons name="ellipsis-horizontal" size={18} color={theme.textMuted} />
        </Pressable>
      </View>
    </Pressable>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}, ${date.toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit' },
  )}`;
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    borderRadius: 16,
    borderWidth: 1,
    padding: 10,
    marginBottom: 10,
    alignItems: 'center',
    gap: 12,
  },
  thumb: { width: 52, height: 68, borderRadius: 8, backgroundColor: '#ddd' },
  body: { flex: 1 },
  title: { fontSize: 16, fontWeight: '700' },
  meta: { fontSize: 12, marginTop: 2 },
  date: { fontSize: 11, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 6 },
  iconButton: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});
