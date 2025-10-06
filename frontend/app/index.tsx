import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Dimensions, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View, Image as RNImage, ScrollView } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import Svg, { Path, G, Circle, Rect, Ellipse, Text as SvgText } from "react-native-svg";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, cancelAnimation } from "react-native-reanimated";
import { GLView } from "expo-gl";
import { Renderer } from "expo-three";
import * as THREE from "three";

const EXPO_PUBLIC_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Polygon { points: number[][] }
interface GroupMeta { type?: string; angle?: number; aspect?: number; center?: number[]; rail?: { p1: number[]; p2: number[] } | null; object_label?: string | null; match_score?: number; trace_points?: number[][] | null }
interface Group { id: number; color: string; layer: number; polygon: Polygon; box: number[]; members: number[]; meta?: GroupMeta }
interface SegmentResponse { width: number; height: number; polygons: Polygon[]; boxes: number[][]; groups?: Group[] }

type Personality = "shy" | "adventurous" | "courageous" | "ferocious";
interface Character { id: string; kind: Personality; color: string; size: number; startX: number; startY: number; layer: "behind" | "front"; name?: string; attractor?: { x: number; y: number } | null; avoid?: { x: number; y: number } | null; hopA?: { x: number; y: number } | null; hopB?: { x: number; y: number } | null; rail?: { p1: { x: number; y: number }; p2: { x: number; y: number } } | null; spriteId?: string | null }

interface CharacterPart { type: "circle" | "ellipse" | "rect" | "path"; props: Record<string, any> }
interface CharacterConfig { id: string; name: string; kind: string; default_size: number; color: string; parts: CharacterPart[]; created_at: string }

function pick<T>(arr: T[], fallback: T): T { return arr.length ? arr[Math.floor(Math.random() * arr.length)] : fallback }
function centerOfBox(b: number[]) { const [x, y, w, h] = b; return { x: x + w / 2, y: y + h / 2 } }
function topOfBox(b: number[]) { const [x, y, w] = b; return { x: x + w / 2, y: y } }
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// ... existing code (3D overlay, sprites) remains ...

export default function Index() {
  const win = Dimensions.get("window");
  const [canvas, setCanvas] = useState<{ w: number; h: number }>({ w: win.width, h: win.height });
  const [stage, setStage] = useState<{ x: number; y: number; w: number; h: number }>({ x: 0, y: 0, w: win.width, h: win.height });

  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentResponse | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showCloudPanel, setShowCloudPanel] = useState(false);
  const [showCharPanel, setShowCharPanel] = useState(false);
  const [showLibraryPanel, setShowLibraryPanel] = useState(false);
  const [showOutlines, setShowOutlines] = useState(true);
  const [show3D, setShow3D] = useState(true);
  const [showObjectTraces, setShowObjectTraces] = useState(true);
  const [showObjectLabels, setShowObjectLabels] = useState(true);
  const [sensitivity, setSensitivity] = useState<'tiny'|'normal'|'aggressive'>('normal');

  const [desiredCounts, setDesiredCounts] = useState<Record<Personality, number>>({ shy: 1, adventurous: 1, courageous: 1, ferocious: 0 });
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<string[]>([]);
  const [library, setLibrary] = useState<CharacterConfig[]>([]);

  const computeStage = useCallback((canvasW: number, canvasH: number, imgW?: number, imgH?: number) => {
    if (!imgW || !imgH) return { x: 0, y: 0, w: canvasW, h: canvasH };
    const s = Math.min(canvasW / imgW, canvasH / imgH);
    const w = Math.max(1, Math.floor(imgW * s));
    const h = Math.max(1, Math.floor(imgH * s));
    const x = Math.floor((canvasW - w) / 2);
    const y = Math.floor((canvasH - h) / 2);
    return { x, y, w, h };
  }, []);

  const scale = useMemo(() => { if (!segments) return { sx: 1, sy: 1 }; return { sx: stage.w / (segments.width || 1), sy: stage.h / (segments.height || 1) } }, [stage, segments]);

  const requestPermissions = useCallback(async () => {
    if (Platform.OS !== "web") {
      const cam = await ImagePicker.requestCameraPermissionsAsync();
      const lib = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (cam.status !== "granted" || lib.status !== "granted") Alert.alert("Permissions required", "Camera and media permissions are needed.");
    }
  }, []);
  useEffect(() => { requestPermissions(); }, [requestPermissions]);

  const ensurePortrait = useCallback(async (asset: ImagePicker.ImagePickerAsset) => {
    try {
      const w = asset.width ?? 0; const h = asset.height ?? 0;
      if (w > h && asset.uri) { const result = await manipulateAsync(asset.uri, [{ rotate: 90 }], { compress: 0.8, format: SaveFormat.JPEG, base64: true }); return { uri: result.uri, base64: result.base64 ?? null, w: result.width, h: result.height } }
      if (asset.uri) { const result = await manipulateAsync(asset.uri, [], { compress: 0.8, format: SaveFormat.JPEG, base64: true }); return { uri: result.uri, base64: result.base64 ?? null, w: result.width, h: result.height } }
    } catch (e) { return { uri: asset.uri ?? null, base64: asset.base64 ?? null, w: asset.width ?? 0, h: asset.height ?? 0 } }
    return { uri: asset.uri ?? null, base64: asset.base64 ?? null, w: asset.width ?? 0, h: asset.height ?? 0 }
  }, []);

  const pickFromLibrary = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
        setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false);
        const st = computeStage(canvas.w, canvas.h, portrait.w, portrait.h); setStage(st);
      }
    } catch (e: any) { setError(e?.message || "Failed to pick image") }
  }, [ensurePortrait, canvas, computeStage]);

  const takePhoto = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchCameraAsync({ quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
        setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false);
        const st = computeStage(canvas.w, canvas.h, portrait.w, portrait.h); setStage(st);
      }
    } catch (e: any) { setError(e?.message || "Failed to take photo") }
  }, [ensurePortrait, canvas, computeStage]);

  const segment = useCallback(async (opts?: { keepCloudPanelOpen?: boolean }) => {
    if (!imageBase64) return; if (!EXPO_PUBLIC_BACKEND_URL) { setError("Backend URL missing"); return }
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/segment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: imageBase64, sensitivity }) });
      if (!res.ok) { const txt = await res.text(); throw new Error(`Segmentation failed: ${res.status} ${txt}`) }
      const json: SegmentResponse = await res.json(); setSegments(json);
      const st = computeStage(canvas.w, canvas.h, json.width, json.height); setStage(st);
      if (!opts?.keepCloudPanelOpen) { setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false); }
    } catch (e: any) { setError(e?.message || "Segmentation error") } finally { setLoading(false) }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, canvas, computeStage, sensitivity]);

  // Re-segment when sensitivity changes while Clouds panel is open
  useEffect(() => {
    if (imageBase64) {
      segment({ keepCloudPanelOpen: true });
    }
  }, [sensitivity]);

  const renderGroupOutlines = () => {
    if (!segments) return null;
    const hasGroups = segments.groups && segments.groups.length > 0;
    if (!hasGroups && !showOutlines) return null;

    return (
      <Svg width={stage.w} height={stage.h} viewBox={`0 0 ${segments.width} ${segments.height}`}>
        {hasGroups ? (
          (segments.groups || []).map((g) => {
            const d = g.polygon.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ') + ' Z';
            const rail = g.meta?.rail;
            const obj = g.meta?.object_label;
            const trace = g.meta?.trace_points;
            return (
              <G key={`g-${g.id}`}>
                {showOutlines ? <Path d={d} stroke={g.color} strokeWidth={3} fill={g.color + '22'} /> : null}
                {rail ? (<Path d={`M ${rail.p1[0]} ${rail.p1[1]} L ${rail.p2[0]} ${rail.p2[1]}`} stroke={g.color} strokeDasharray="6 4" strokeWidth={3} />) : null}
                {showObjectTraces && trace ? (
                  <Path d={`M ${trace.map((p)=>`${p[0]} ${p[1]}`).join(' L ') } Z`} stroke="#FFFFFF" strokeDasharray="4 3" strokeOpacity={0.95} strokeWidth={2.5} fill="none" />
                ) : null}
                {showObjectLabels && obj ? (
                  <SvgText x={(g.meta?.center?.[0] || 0) + 6} y={(g.meta?.center?.[1] || 0) + 6} fill="#FFFFFF" fontSize={14} fontWeight="700">
                    {obj}
                  </SvgText>
                ) : null}
              </G>
            );
          })
        ) : (
          (segments.polygons || []).map((poly, idx) => {
            const d = poly.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ') + ' Z';
            return <Path key={`p-${idx}`} d={d} stroke="#00D1FF" strokeWidth={3} fill="rgba(255,255,255,0.06)" />;
          })
        )}
      </Svg>
    );
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        <View style={styles.row}>
          <TouchableOpacity style={styles.button} onPress={takePhoto}><Text style={styles.buttonText}>Take</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={pickFromLibrary}><Text style={styles.buttonText}>Pick</Text></TouchableOpacity>
          <TouchableOpacity style={[styles.button, !imageBase64 ? styles.buttonDisabled : null]} onPress={() => segment()} disabled={!imageBase64 || loading}><Text style={styles.buttonText}>{loading ? "Detecting..." : "Detect"}</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={() => { setShowCloudPanel(v => !v); setShowOutlines(true); }}><Text style={styles.buttonText}>Clouds</Text></TouchableOpacity>
        </View>

        {showCloudPanel && (
          <View style={styles.panelBox}>
            <Text style={styles.panelTitle}>Clouds & Matching</Text>
            <View style={[styles.row, { justifyContent: 'flex-start' }]}>
              <TouchableOpacity style={[styles.button, sensitivity==='tiny' && styles.cardActive]} onPress={()=>setSensitivity('tiny')}><Text style={styles.buttonText}>Tiny</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.button, sensitivity==='normal' && styles.cardActive]} onPress={()=>setSensitivity('normal')}><Text style={styles.buttonText}>Normal</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.button, sensitivity==='aggressive' && styles.cardActive]} onPress={()=>setSensitivity('aggressive')}><Text style={styles.buttonText}>Aggressive</Text></TouchableOpacity>
              <TouchableOpacity style={styles.button} onPress={()=>setShowOutlines(v=>!v)}><Text style={styles.buttonText}>{showOutlines? 'Outlines On':'Outlines Off'}</Text></TouchableOpacity>
              <TouchableOpacity style={styles.button} onPress={()=>setShowObjectTraces(v=>!v)}><Text style={styles.buttonText}>{showObjectTraces? 'Traces On':'Traces Off'}</Text></TouchableOpacity>
              <TouchableOpacity style={styles.button} onPress={()=>setShowObjectLabels(v=>!v)}><Text style={styles.buttonText}>{showObjectLabels? 'Labels On':'Labels Off'}</Text></TouchableOpacity>
            </View>
          </View>
        )}

        <View style={styles.canvas} onLayout={(e) => { const cw = e.nativeEvent.layout.width, ch = e.nativeEvent.layout.height; setCanvas({ w: cw, h: ch }); const st = computeStage(cw, ch, segments?.width, segments?.height); setStage(st); }}>
          {imageUri ? (
            <RNImage source={{ uri: imageUri }} style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} resizeMode="stretch" />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
              <Text style={styles.placeholderText}>Capture a sky photo to begin</Text>
            </View>
          )}

          <View style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} pointerEvents="none">
            {renderGroupOutlines()}
          </View>

          {loading ? (<View style={styles.loadingOverlay}><ActivityIndicator size="large" color="#fff" /></View>) : null}
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0b0f14" },
  container: { flex: 1, paddingHorizontal: 12, paddingTop: 8, gap: 8 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 8, flexWrap: 'wrap' },
  button: { backgroundColor: "#1f2a44", paddingHorizontal: 10, paddingVertical: 10, borderRadius: 10 },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { color: "#EAF3FF", fontSize: 13, fontWeight: "600" },
  panelBox: { backgroundColor: "#0f1624", borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: "#1f2a44" },
  panelTitle: { color: "#e5f1ff", fontSize: 16, fontWeight: "700" },
  canvas: { flex: 1, borderRadius: 12, overflow: "hidden", backgroundColor: "#0f1624" },
  placeholder: { justifyContent: "center", alignItems: "center" },
  placeholderText: { color: "#7b8da8" },
  loadingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "center", alignItems: "center" },
});