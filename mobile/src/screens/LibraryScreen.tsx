import React, { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CompositeScreenProps } from '@react-navigation/native';
import { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import * as Crypto from 'expo-crypto';
import { RootStackParamList, TabParamList } from '../lib/navigation';
import { deleteDocument, listDocuments, renameDocument } from '../lib/library';
import { persistCapture } from '../lib/imageOps';
import { DocumentRecord, ScanPage } from '../lib/types';
import { useTheme } from '../theme/theme';
import DocumentRow from '../components/DocumentRow';

type Props = CompositeScreenProps<
  BottomTabScreenProps<TabParamList, 'Home'>,
  NativeStackScreenProps<RootStackParamList>
>;

const MAX_GALLERY_SELECTION = 1000;
const RECENT_COUNT = 5;

export default function LibraryScreen({ navigation }: Props) {
  const theme = useTheme();
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);

  const refresh = useCallback(() => {
    listDocuments().then(setDocuments);
  }, []);

  useFocusEffect(refresh);

  async function handleImportPhotos() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Photo access needed', 'Allow photo library access to import pictures as a PDF.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 1,
      selectionLimit: MAX_GALLERY_SELECTION,
    });

    if (result.canceled || result.assets.length === 0) return;

    const pages: ScanPage[] = [];
    setImportProgress({ done: 0, total: result.assets.length });
    try {
      for (const asset of result.assets) {
        const id = Crypto.randomUUID();
        const { uri, width, height } = await persistCapture(asset.uri, id);
        pages.push({
          id,
          uri,
          originalUri: uri,
          rotation: 0,
          width: asset.width || width,
          height: asset.height || height,
        });
        setImportProgress((prev) => (prev ? { done: prev.done + 1, total: prev.total } : prev));
      }
    } finally {
      setImportProgress(null);
    }

    navigation.navigate('Review', { pages });
  }

  async function handleShare(doc: DocumentRecord) {
    const canShare = await Sharing.isAvailableAsync();
    if (!canShare) {
      Alert.alert('Sharing unavailable', 'Sharing is not available on this device.');
      return;
    }
    await Sharing.shareAsync(doc.pdfUri, {
      mimeType: 'application/pdf',
      dialogTitle: doc.title,
      UTI: 'com.adobe.pdf',
    });
  }

  function confirmDelete(doc: DocumentRecord) {
    Alert.alert('Delete PDF', `Delete "${doc.title}"? This can't be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await deleteDocument(doc.id);
          refresh();
        },
      },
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

  const recent = documents.slice(0, RECENT_COUNT);

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: theme.text }]}>
          <Text style={{ color: theme.accent }}>Eazy</Text>
          Scanner
        </Text>
        <Text style={[styles.subtitle, { color: theme.textMuted }]}>
          Scan documents, IDs, and receipts into clean, edge-cropped PDFs.
        </Text>
      </View>

      <FlatList
        data={recent}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <>
            <Pressable onPress={() => navigation.navigate('Scan')}>
              <LinearGradient
                colors={theme.accentGradient}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.hero}
              >
                <View style={styles.heroIcon}>
                  <Ionicons name="scan-outline" size={26} color="#fff" />
                </View>
                <View style={styles.heroBody}>
                  <Text style={styles.heroTitle}>Scan Document</Text>
                  <Text style={styles.heroSubtitle}>Auto-crop & create PDF</Text>
                </View>
                <View style={styles.heroChevron}>
                  <Ionicons name="chevron-forward" size={18} color="#fff" />
                </View>
              </LinearGradient>
            </Pressable>

            <View style={styles.secondaryRow}>
              <Pressable
                style={[styles.secondaryCard, { backgroundColor: theme.surface, borderColor: theme.border }]}
                onPress={() => navigation.navigate('Camera')}
              >
                <View style={styles.secondaryTop}>
                  <View style={[styles.secondaryIcon, { backgroundColor: theme.iconBgBlue }]}>
                    <Ionicons name="camera-outline" size={20} color={theme.accent} />
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </View>
                <Text style={[styles.secondaryTitle, { color: theme.text }]}>Take Photo</Text>
                <Text style={[styles.secondarySubtitle, { color: theme.textMuted }]}>Capture and save</Text>
              </Pressable>

              <Pressable
                style={[styles.secondaryCard, { backgroundColor: theme.surface, borderColor: theme.border }]}
                onPress={handleImportPhotos}
              >
                <View style={styles.secondaryTop}>
                  <View style={[styles.secondaryIcon, { backgroundColor: theme.iconBgPurple }]}>
                    <Ionicons name="images-outline" size={20} color={theme.purple} />
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </View>
                <Text style={[styles.secondaryTitle, { color: theme.text }]}>Import from Gallery</Text>
                <Text style={[styles.secondarySubtitle, { color: theme.textMuted }]}>
                  Select up to {MAX_GALLERY_SELECTION} photos
                </Text>
              </Pressable>
            </View>

            {importProgress && (
              <View style={[styles.progressBanner, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.progressText, { color: theme.accent }]}>
                  Importing {importProgress.done} of {importProgress.total}…
                </Text>
              </View>
            )}

            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Scans</Text>
              {documents.length > RECENT_COUNT && (
                <Pressable style={styles.seeAll} onPress={() => navigation.navigate('AllDocuments')}>
                  <Text style={[styles.seeAllText, { color: theme.accent }]}>See All</Text>
                  <Ionicons name="chevron-forward" size={14} color={theme.accent} />
                </Pressable>
              )}
            </View>
          </>
        }
        ListEmptyComponent={
          <Text style={[styles.empty, { color: theme.textMuted }]}>
            No PDFs yet. Scan a document or import photos to get started.
          </Text>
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
  header: { paddingHorizontal: 20, marginBottom: 16 },
  title: { fontSize: 30, fontWeight: '800' },
  subtitle: { fontSize: 14, marginTop: 4, lineHeight: 20 },
  listContent: { paddingHorizontal: 20, paddingBottom: 40 },
  hero: {
    borderRadius: 18,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 12,
  },
  heroIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroBody: { flex: 1 },
  heroTitle: { color: '#fff', fontSize: 17, fontWeight: '700' },
  heroSubtitle: { color: 'rgba(255,255,255,0.85)', fontSize: 13, marginTop: 2 },
  heroChevron: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryRow: { flexDirection: 'row', gap: 12, marginBottom: 12 },
  secondaryCard: { flex: 1, borderRadius: 16, borderWidth: 1, padding: 14 },
  secondaryTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  secondaryIcon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  secondaryTitle: { fontSize: 15, fontWeight: '700', marginTop: 12 },
  secondarySubtitle: { fontSize: 12, marginTop: 2 },
  progressBanner: { borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 12 },
  progressText: { fontSize: 13, fontWeight: '600' },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
    marginTop: 4,
  },
  sectionTitle: { fontSize: 20, fontWeight: '800' },
  seeAll: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  seeAllText: { fontSize: 14, fontWeight: '600' },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 14 },
});
