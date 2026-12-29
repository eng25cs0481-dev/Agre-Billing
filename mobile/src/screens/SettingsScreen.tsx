import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Linking } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useAppStore } from '../stores/appStore';

const CURRENT_VERSION = 'v1.1.1';
const GITHUB_REPO = 'eng25cs0481-dev/Agre-Billing';

interface SettingsScreenProps {
  onBack?: () => void;
}

export function SettingsScreen({ onBack }: SettingsScreenProps) {
  const company = useAppStore((s) => s.company);
  const [checking, setChecking] = useState(false);
  const [latestRelease, setLatestRelease] = useState<{ tag: string; downloadUrl?: string } | null>(null);

  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
  const projectLabel = supabaseUrl
    ? supabaseUrl.replace(/^https?:\/\//, '').split('.')[0]
    : 'Not configured';
  const appEnv = process.env.EXPO_PUBLIC_APP_ENV || 'production';

  const handleCheckUpdate = async () => {
    setChecking(true);
    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
      if (!res.ok) {
        Alert.alert('Update Check', `Could not check releases (HTTP ${res.status}).`);
        return;
      }
      const data = await res.json();
      const tag = data.tag_name || CURRENT_VERSION;
      let apkUrl = data.html_url;
      if (Array.isArray(data.assets)) {
        const apkAsset = data.assets.find((a: any) => typeof a.name === 'string' && a.name.endsWith('.apk'));
        if (apkAsset?.browser_download_url) apkUrl = apkAsset.browser_download_url;
      }

      if (tag !== CURRENT_VERSION) {
        setLatestRelease({ tag, downloadUrl: apkUrl });
        Alert.alert(
          'New Version Available',
          `Version ${tag} is available (Current: ${CURRENT_VERSION}).`,
          [
            { text: 'Later', style: 'cancel' },
            { text: 'Download Update', onPress: () => Linking.openURL(apkUrl) },
          ]
        );
      } else {
        Alert.alert('Up to Date', `Agre Billing Mobile is on the latest version (${CURRENT_VERSION}).`);
      }
    } catch {
      Alert.alert('Update Check Failed', 'Unable to reach GitHub right now. Check your internet connection.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <ScrollView style={styles.container}>
      {onBack && (
        <TouchableOpacity style={styles.backRow} onPress={onBack}>
          <Feather name="arrow-left" size={20} color="#0c3c78" />
          <Text style={styles.backText}>Back to Dashboard</Text>
        </TouchableOpacity>
      )}

      <View style={styles.card}>
        <Text style={styles.shopName}>{company?.name || 'Agre Billing'}</Text>
        <Text style={styles.shopSub}>Mobile Counter POS & Billing</Text>
        <Text style={styles.fyText}>
          Books from: {company?.books_beginning_date || 'Not set'}
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>CLOUD DATABASE & SYNC</Text>
        <View style={styles.row}>
          <Text style={styles.label}>Environment</Text>
          <Text style={styles.value}>{appEnv}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Backend Project</Text>
          <Text style={styles.value}>{projectLabel}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Storage</Text>
          <Text style={styles.value}>Local SQLite + Auto Sync</Text>
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>APP UPDATES</Text>
        <View style={styles.row}>
          <Text style={styles.label}>Installed Version</Text>
          <Text style={styles.value}>{CURRENT_VERSION}</Text>
        </View>

        <TouchableOpacity style={styles.updateBtn} onPress={handleCheckUpdate} disabled={checking}>
          {checking ? (
            <ActivityIndicator color="#ffffff" size="small" />
          ) : (
            <Text style={styles.updateBtnText}>Check for Updates</Text>
          )}
        </TouchableOpacity>

        {latestRelease?.downloadUrl && (
          <TouchableOpacity
            style={styles.downloadBanner}
            onPress={() => Linking.openURL(latestRelease.downloadUrl!)}
          >
            <Text style={styles.downloadBannerText}>Download Version {latestRelease.tag}</Text>
          </TouchableOpacity>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc', padding: 14 },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  backText: { color: '#0c3c78', fontWeight: '700', fontSize: 14 },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 16,
    marginBottom: 12,
  },
  shopName: { fontSize: 18, fontWeight: 'bold', color: '#0c3c78' },
  shopSub: { fontSize: 12, color: '#475569', marginTop: 2 },
  fyText: { fontSize: 11, color: '#15803d', fontWeight: 'bold', marginTop: 4 },
  sectionTitle: { fontSize: 11, fontWeight: 'bold', color: '#0c3c78', marginBottom: 10, letterSpacing: 0.5 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  label: { fontSize: 12, color: '#64748b' },
  value: { fontSize: 12, fontWeight: '600', color: '#1e293b' },
  updateBtn: { backgroundColor: '#0c3c78', paddingVertical: 10, borderRadius: 6, alignItems: 'center', marginTop: 12 },
  updateBtnText: { color: '#ffffff', fontWeight: 'bold', fontSize: 13 },
  downloadBanner: { marginTop: 10, backgroundColor: '#15803d', padding: 10, borderRadius: 6, alignItems: 'center' },
  downloadBannerText: { color: '#ffffff', fontWeight: 'bold', fontSize: 12 },
});
