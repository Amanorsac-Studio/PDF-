import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../theme/theme';

const APP_VERSION = '1.0.0';

export default function SettingsScreen() {
  const theme = useTheme();

  function confirmClearAll() {
    Alert.alert(
      'Delete all scans',
      'This permanently deletes every PDF saved in EazyScanner on this device. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Everything',
          style: 'destructive',
          onPress: async () => {
            const pdfDir = `${FileSystem.documentDirectory}eazyscanner-pdfs/`;
            const scansDir = `${FileSystem.documentDirectory}eazyscanner-pages/`;
            await FileSystem.deleteAsync(pdfDir, { idempotent: true });
            await FileSystem.deleteAsync(scansDir, { idempotent: true });
            await AsyncStorage.removeItem('eazyscanner.library.index.v1');
            Alert.alert('Done', 'All scans have been deleted.');
          },
        },
      ],
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <Text style={[styles.title, { color: theme.text }]}>Settings</Text>

      <View style={[styles.section, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Row icon="information-circle-outline" label="Version" value={APP_VERSION} theme={theme} />
        <Row icon="lock-closed-outline" label="Privacy" value="Everything stays on your device" theme={theme} last />
      </View>

      <Pressable
        style={[styles.section, styles.dangerRow, { backgroundColor: theme.surface, borderColor: theme.border }]}
        onPress={confirmClearAll}
      >
        <Ionicons name="trash-outline" size={18} color={theme.danger} />
        <Text style={[styles.dangerText, { color: theme.danger }]}>Delete all scans</Text>
      </Pressable>
    </View>
  );
}

function Row({
  icon,
  label,
  value,
  theme,
  last,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  theme: ReturnType<typeof useTheme>;
  last?: boolean;
}) {
  return (
    <View style={[styles.row, !last && { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
      <Ionicons name={icon} size={18} color={theme.textMuted} style={styles.rowIcon} />
      <Text style={[styles.rowLabel, { color: theme.text }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: theme.textMuted }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 64, paddingHorizontal: 20 },
  title: { fontSize: 28, fontWeight: '800', marginBottom: 20 },
  section: { borderRadius: 16, borderWidth: 1, marginBottom: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 14, gap: 10 },
  rowIcon: { width: 20 },
  rowLabel: { flex: 1, fontSize: 15, fontWeight: '600' },
  rowValue: { fontSize: 13 },
  dangerRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 14, gap: 10 },
  dangerText: { fontSize: 15, fontWeight: '600' },
});
