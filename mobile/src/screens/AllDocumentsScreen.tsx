import React, { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import * as Sharing from 'expo-sharing';
import { RootStackParamList } from '../lib/navigation';
import { deleteDocument, listDocuments, renameDocument } from '../lib/library';
import { DocumentRecord } from '../lib/types';
import { useTheme } from '../theme/theme';
import DocumentRow from '../components/DocumentRow';

type Props = NativeStackScreenProps<RootStackParamList, 'AllDocuments'>;

export default function AllDocumentsScreen({ navigation }: Props) {
  const theme = useTheme();
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);

  const refresh = useCallback(() => {
    listDocuments().then(setDocuments);
  }, []);

  useFocusEffect(refresh);

  async function handleShare(doc: DocumentRecord) {
    const canShare = await Sharing.isAvailableAsync();
    if (!canShare) {
      Alert.alert('Sharing unavailable', 'Sharing is not available on this device.');
      return;
    }
    await Sharing.shareAsync(doc.pdfUri, { mimeType: 'application/pdf', dialogTitle: doc.title, UTI: 'com.adobe.pdf' });
  }

  function confirmDelete(doc: DocumentRecord) {
    Alert.alert('Delete PDF', `Delete "${doc.title}"? This can't be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await deleteDocument(doc.id); refresh(); } },
    ]);
  }

  function promptRename(doc: DocumentRecord) {
    Alert.prompt?.(
      'Rename document',
      undefined,
      async (text) => {
        if (text && text.trim()) {
          await renameDocument(doc.id, text.trim());
          refresh();
        }
      },
      'plain-text',
      doc.title,
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={styles.backButton}>
          <Ionicons name="chevron-back" size={22} color={theme.text} />
        </Pressable>
        <Text style={[styles.title, { color: theme.text }]}>All Scans</Text>
        <View style={styles.backButton} />
      </View>
      <FlatList
        data={documents}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: theme.textMuted }]}>No PDFs yet.</Text>
        }
        renderItem={({ item }) => (
          <DocumentRow
            theme={theme}
            document={item}
            onPress={() => handleShare(item)}
            onShare={() => handleShare(item)}
            onDelete={() => confirmDelete(item)}
            onRename={() => promptRename(item)}
          />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 64 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, marginBottom: 12 },
  backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '700' },
  listContent: { paddingHorizontal: 20, paddingBottom: 40 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 14 },
});
