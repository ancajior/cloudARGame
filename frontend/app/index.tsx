import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Dimensions, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View, Image as RNImage, ScrollView } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import Svg, { Path, Circle, G } from "react-native-svg";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, cancelAnimation } from "react-native-reanimated";

const EXPO_PUBLIC_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Polygon { points: number[][] }
interface SegmentResponse { width: number; height: number; polygons: Polygon[]; boxes: number[][] }

type Personality = "shy" | "adventurous" | "courageous" | "ferocious";
interface Character {
  id: string;
  kind: Personality;
  color: string;
  size: number;
  startX: number;
  startY: number;
  layer: "behind" | "front";
  name?: string;
  attractor?: { x: number; y: number } | null;
  avoid?: { x: number; y: number } | null;
  hopA?: { x: number; y: number } | null;
  hopB?: { x: number; y: number } | null;
}

interface CharacterTemplate { id: string; name: string; kind: Personality; color: string; size?: number }

const MAGICAL_TEMPLATES: CharacterTemplate[] = [
  { id: "hermione", name: "Hermione Granger", kind: "courageous", color: "#6B8E23" },
  { id: "percy", name: "Percy Jackson", kind: "adventurous", color: "#1E90FF" },
  { id: "elsa", name: "Elsa", kind: "courageous", color: "#87CEFA" },
  { id: "moana", name: "Moana", kind: "adventurous", color: "#F59E0B" },
  { id: "simba", name: "Simba", kind: "courageous", color: "#EAB308" },
  { id: "olaf", name: "Olaf", kind: "shy", color: "#FFFFFF" },
  { id: "pooh", name: "Winnie the Pooh", kind: "shy", color: "#FBBF24" },
  { id: "katniss", name: "Katniss Everdeen", kind: "courageous", color: "#9CA3AF" },
  { id: "annegg", name: "Anne of Green Gables", kind: "adventurous", color: "#EF4444" },
  { id: "matilda", name: "Matilda Wormwood", kind: "courageous", color: "#8B5CF6" },
  { id: "alice", name: "Alice", kind: "adventurous", color: "#60A5FA" },
  { id: "pevensies", name: "Pevensie Siblings", kind: "courageous", color: "#10B981" },
  { id: "bilbo", name: "Bilbo Baggins", kind: "adventurous", color: "#A3E635" },
  { id: "spiderman", name: "Spider-Man", kind: "courageous", color: "#EF4444" },
  { id: "mo_amari", name: "Mo (Amari)", kind: "courageous", color: "#3B82F6" },
  { id: "jacksparrow", name: "Captain Jack Sparrow", kind: "adventurous", color: "#F59E0B" },
  { id: "badguys", name: "The Bad Guys", kind: "courageous", color: "#6B7280" },
  { id: "dragon", name: "Dragonrider/Dragon", kind: "ferocious", color: "#7C3AED" },
  { id: "artemis", name: "Artemis Fowl", kind: "courageous", color: "#14B8A6" },
  { id: "anne_shirley", name: "Anne Shirley", kind: "adventurous", color: "#F43F5E" },
];

function pick<T>(arr: T[], fallback: T): T { return arr.length ? arr[Math.floor(Math.random() * arr.length)] : fallback }
function centerOfBox(b: number[]) { const [x, y, w, h] = b; return { x: x + w / 2, y: y + h / 2 } }
function topOfBox(b: number[]) { const [x, y, w] = b; return { x: x + w / 2, y: y } }
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// Sprite
const CharacterSprite: React.FC<{ c: Character; bounds: { w: number; h: number } }>
= ({ c, bounds }) => {
  const x = useSharedValue(c.startX); const y = useSharedValue(c.startY); const scale = useSharedValue(1);
  useEffect(() => () => { cancelAnimation(x); cancelAnimation(y); cancelAnimation(scale); }, []);
  useEffect(() => {
    const m = 12; const maxX = Math.max(m, bounds.w - c.size - m); const maxY = Math.max(m, bounds.h - c.size - m);
    if (c.kind === "shy") {
      let tx = clamp(c.startX + 8, m, maxX), ty = clamp(c.startY + 6, m, maxY);
      if (c.avoid) {
        const dx = c.startX - c.avoid.x; const dy = c.startY - c.avoid.y; const len = Math.max(1, Math.hypot(dx, dy));
        tx = clamp(c.startX + (dx / len) * 24, m, maxX); ty = clamp(c.startY + (dy / len) * 18, m, maxY);
      }
      x.value = withRepeat(withTiming(tx, { duration: 2400, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(ty, { duration: 2800, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "ferocious") {
      x.value = withRepeat(withTiming(maxX, { duration: 2600, easing: Easing.inOut(Easing.cubic) }), -1, true);
      y.value = withRepeat(withTiming(clamp(c.startY + 10, m, maxY), { duration: 2200, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.15, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "adventurous") {
      const A = c.hopA || { x: clamp(c.startX + 40, m, maxX), y: clamp(c.startY - 60, m, maxY) };
      const B = c.hopB || { x: clamp(c.startX + 120, m, maxX), y: clamp(c.startY - 60, m, maxY) };
      x.value = withRepeat(withTiming(B.x, { duration: 1800, easing: Easing.inOut(Easing.quad) }), -1, true);
      const jumpTop = clamp(Math.min(A.y, B.y) - 20, m, maxY);
      y.value = withRepeat(withTiming(jumpTop, { duration: 800, easing: Easing.out(Easing.cubic) }), -1, true);
      scale.value = withRepeat(withTiming(1.1, { duration: 800, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "courageous") {
      const target = c.attractor || { x: clamp(c.startX + 20, m, maxX), y: clamp(c.startY + 10, m, maxY) };
      const right = clamp(target.x + 20, m, maxX);
      x.value = withRepeat(withTiming(right, { duration: 650, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(clamp(target.y + 6, m, maxY), { duration: 700, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.2, { duration: 650, easing: Easing.inOut(Easing.back(1.2)) }), -1, true);
    }
  }, [bounds.w, bounds.h, c.attractor, c.avoid, c.hopA, c.hopB]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return (
    <Animated.View style={[styles.character, { width: c.size, height: c.size }, style]}>
      <Svg width={c.size} height={c.size}>
        <G>
          <Circle cx={c.size / 2} cy={c.size / 2} r={(c.size / 2) - 2} fill={c.color} />
          <Circle cx={c.size * 0.4} cy={c.size * 0.42} r={Math.max(1.5, c.size * 0.08)} fill="#fff" />
          <Circle cx={c.size * 0.6} cy={c.size * 0.42} r={Math.max(1.5, c.size * 0.08)} fill="#fff" />
        </G>
      </Svg>
    </Animated.View>
  )
}

export default function Index() {
  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentResponse | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showPicker, setShowPicker] = useState(false);
  const [desiredCounts, setDesiredCounts] = useState<Record<Personality, number>>({ shy: 1, adventurous: 1, courageous: 1, ferocious: 0 });
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<string[]>([]);

  const win = Dimensions.get("window");
  const initialW = Math.min(win.width - 32, 420);
  const [renderSize, setRenderSize] = useState<{ w: number; h: number }>({ w: initialW, h: Math.round(initialW * 1.6) });

  const scale = useMemo(() => { if (!segments) return { sx: 1, sy: 1 }; return { sx: renderSize.w / segments.width, sy: renderSize.h / segments.height } }, [renderSize, segments]);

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
      if (w > h && asset.uri) {
        const result = await manipulateAsync(asset.uri, [{ rotate: 90 }], { compress: 0.8, format: SaveFormat.JPEG, base64: true });
        return { uri: result.uri, base64: result.base64 ?? null };
      }
      if (asset.uri) {
        const result = await manipulateAsync(asset.uri, [], { compress: 0.8, format: SaveFormat.JPEG, base64: true });
        return { uri: result.uri, base64: result.base64 ?? null };
      }
    } catch (e) { return { uri: asset.uri ?? null, base64: asset.base64 ?? null } }
    return { uri: asset.uri ?? null, base64: asset.base64 ?? null }
  }, []);

  const pickFromLibrary = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
      }
    } catch (e: any) { setError(e?.message || "Failed to pick image") }
  }, [ensurePortrait]);

  const takePhoto = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchCameraAsync({ quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
      }
    } catch (e: any) { setError(e?.message || "Failed to take photo") }
  }, [ensurePortrait]);

  const segment = useCallback(async () => {
    if (!imageBase64) return; if (!EXPO_PUBLIC_BACKEND_URL) { setError("Backend URL missing"); return }
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/segment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: imageBase64 }) });
      if (!res.ok) { const txt = await res.text(); throw new Error(`Segmentation failed: ${res.status} ${txt}`) }
      const json: SegmentResponse = await res.json();
      setSegments(json);
      spawnCharacters(json, desiredCounts, selectedTemplateIds);
    } catch (e: any) { setError(e?.message || "Segmentation error") } finally { setLoading(false) }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, desiredCounts, selectedTemplateIds, renderSize.w, renderSize.h]);

  // New: size calculation based on cloud box
  const sizeFromBox = useCallback((kind: Personality, box: number[] | null) => {
    const minPx = 16; const maxPx = Math.max(40, Math.floor(renderSize.w * 0.14));
    const ratioMap: Record<Personality, number> = { shy: 0.08, adventurous: 0.1, courageous: 0.1, ferocious: 0.12 };
    const ratio = ratioMap[kind];
    if (!box) return clamp(Math.floor((renderSize.w * ratio) * 0.6), minPx, maxPx);
    const w = Math.max(1, box[2]); const h = Math.max(1, box[3]);
    const base = Math.min(w, h) * ratio;
    return clamp(Math.floor(base), minPx, maxPx);
  }, [renderSize.w]);

  function spawnCharacters(seg: SegmentResponse, counts: Record<Personality, number>, templateIds: string[]) {
    const sx = (renderSize.w / seg.width) || 1; const sy = (renderSize.h / seg.height) || 1;
    const scaledBoxes = (seg.boxes || []).map(b => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]);
    const sortedByTop = [...scaledBoxes].sort((a, b) => a[1] - b[1]);
    const topBox = sortedByTop[0] || [renderSize.w * 0.25, 40, 80, 40];
    const secondTop = sortedByTop[1] || topBox;
    const randomBox = () => pick(scaledBoxes, topBox);

    const ferociousSpawns: { x: number; y: number }[] = [];

    const makeBase = (kind: Personality, idx: number): Character => {
      const colorMap: Record<Personality, string> = { shy: "#A0AEC0", adventurous: "#4ADE80", courageous: "#60A5FA", ferocious: "#F87171" };
      let boxForKind: number[] | null = null;
      let spawn = { x: renderSize.w * 0.3, y: renderSize.h * 0.3 };
      if (kind === "shy") { boxForKind = randomBox(); spawn = centerOfBox(boxForKind) }
      else if (kind === "adventurous") { boxForKind = topBox; spawn = topOfBox(topBox) }
      else if (kind === "ferocious") { boxForKind = pick(scaledBoxes, topBox); spawn = topOfBox(boxForKind) }
      else if (kind === "courageous") { boxForKind = pick(scaledBoxes, topBox); const f = boxForKind; spawn = { x: f[0] + f[2] * 0.6, y: f[1] + 10 } }

      const size = sizeFromBox(kind, boxForKind);

      const c: Character = {
        id: `${kind}-${Date.now()}-${idx}`,
        kind,
        color: colorMap[kind],
        size,
        startX: clamp(spawn.x - size / 2, 12, renderSize.w - size - 12),
        startY: clamp(spawn.y - size / 2, 12, renderSize.h - size - 12),
        layer: kind === "shy" ? "behind" : "front",
        attractor: null,
        avoid: null,
        hopA: null,
        hopB: null,
      };

      if (kind === "adventurous") { c.hopA = topOfBox(topBox); c.hopB = topOfBox(secondTop) }
      if (kind === "ferocious") { ferociousSpawns.push({ x: c.startX, y: c.startY }) }
      return c;
    };

    // Spawn personality counts
    const list: Character[] = [];
    (Object.keys(counts) as Personality[]).forEach((k) => { for (let i = 0; i < counts[k]; i += 1) list.push(makeBase(k, i)) });

    // Magical selections (dynamic sizes too)
    const selected = MAGICAL_TEMPLATES.filter(t => templateIds.includes(t.id));
    selected.forEach((t, i) => { const base = makeBase(t.kind, i + 1000); list.push({ ...base, color: t.color, name: t.name, id: `${t.id}-${Date.now()}` }) });

    // Wire interactions relative to ferocious
    const primaryFoe = ferociousSpawns[0] || null;
    list.forEach((c) => {
      if (c.kind === "courageous" && primaryFoe) c.attractor = { x: primaryFoe.x, y: primaryFoe.y };
      if (c.kind === "shy" && primaryFoe) c.avoid = { x: primaryFoe.x, y: primaryFoe.y };
    });

    setCharacters(list);
  }

  const toggleTemplate = (id: string) => { setSelectedTemplateIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]) };

  const saveSession = useCallback(async () => {
    if (!segments || !imageBase64) { Alert.alert("Nothing to save", "Capture and detect clouds first."); return }
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image_base64: imageBase64,
          polygons: segments.polygons,
          meta: { imageWidth: segments.width, imageHeight: segments.height, desiredCounts, selectedTemplateIds, savedAt: Date.now() },
        }),
      });
      if (!res.ok) throw new Error(`Save failed: ${res.status}`);
      Alert.alert("Saved", "Your cloud playground was saved for replay.");
    } catch (e: any) { Alert.alert("Save error", e?.message || "Failed to save.") }
  }, [segments, imageBase64, desiredCounts, selectedTemplateIds]);

  const loadLast = useCallback(async () => {
    try {
      const r = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds`);
      if (!r.ok) throw new Error(`Load failed: ${r.status}`);
      const arr = await r.json();
      if (!arr.length) { Alert.alert("No sessions", "Save one first."); return }
      const doc = arr[0]; const meta = doc.meta || {};
      const w = meta.imageWidth || 800, h = meta.imageHeight || 1280;
      const seg: SegmentResponse = { width: w, height: h, polygons: doc.polygons || [], boxes: [] };
      setSegments(seg);
      setDesiredCounts(meta.desiredCounts || desiredCounts); setSelectedTemplateIds(meta.selectedTemplateIds || []);
      const dataUri = `data:image/jpeg;base64,${doc.image_base64}`; setImageBase64(doc.image_base64); setImageUri(dataUri);
      spawnCharacters(seg, meta.desiredCounts || desiredCounts, meta.selectedTemplateIds || []);
      Alert.alert("Loaded", "Restored last saved playground.");
    } catch (e: any) { Alert.alert("Load error", e?.message || "Failed to load.") }
  }, [desiredCounts]);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        <Text style={styles.title}>Cloud Playground</Text>
        <View style={styles.row}>
          <TouchableOpacity style={styles.button} onPress={takePhoto}><Text style={styles.buttonText}>Take Photo</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={pickFromLibrary}><Text style={styles.buttonText}>Pick Image</Text></TouchableOpacity>
          <TouchableOpacity style={[styles.button, !imageBase64 ? styles.buttonDisabled : null]} onPress={segment} disabled={!imageBase64 || loading}>
            <Text style={styles.buttonText}>{loading ? "Processing..." : "Detect Clouds"}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.row}>
          <TouchableOpacity style={styles.button} onPress={() => setShowPicker(v => !v)}>
            <Text style={styles.buttonText}>{showPicker ? "Hide Characters" : "Characters"}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.button, !segments ? styles.buttonDisabled : null]} disabled={!segments} onPress={saveSession}>
            <Text style={styles.buttonText}>Save</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={loadLast}>
            <Text style={styles.buttonText}>Load Last</Text></TouchableOpacity>
        </View>

        {showPicker ? (
          <View style={styles.pickerPanel}>
            <Text style={styles.panelTitle}>Choose Personalities</Text>
            <View style={styles.countRow}>
              {(["shy","adventurous","courageous","ferocious"] as Personality[]).map((k) => (
                <View key={k} style={styles.countItem}>
                  <Text style={styles.countLabel}>{k}</Text>
                  <View style={styles.stepperRow}>
                    <TouchableOpacity style={styles.stepperBtn} onPress={() => setDesiredCounts(c => ({ ...c, [k]: Math.max(0, c[k]-1) }))}><Text style={styles.stepperText}>-</Text></TouchableOpacity>
                    <Text style={styles.countValue}>{desiredCounts[k]}</Text>
                    <TouchableOpacity style={styles.stepperBtn} onPress={() => setDesiredCounts(c => ({ ...c, [k]: c[k]+1 }))}><Text style={styles.stepperText}>+</Text></TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>

            <Text style={[styles.panelTitle, { marginTop: 8 }]}>Magical Characters</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 8 }}>
              {MAGICAL_TEMPLATES.map(t => {
                const active = selectedTemplateIds.includes(t.id);
                return (
                  <TouchableOpacity key={t.id} onPress={() => setSelectedTemplateIds(prev => prev.includes(t.id) ? prev.filter(x => x !== t.id) : [...prev, t.id])} style={[styles.card, active ? styles.cardActive : null]}> 
                    <View style={[styles.colorDot, { backgroundColor: t.color }]} />
                    <Text style={styles.cardText}>{t.name}</Text>
                    <Text style={styles.cardSub}>{t.kind}</Text>
                  </TouchableOpacity>
                )
              })}
            </ScrollView>

            <TouchableOpacity style={[styles.button, { alignSelf: "flex-end" }]} onPress={() => { if (!segments) { Alert.alert("Detect first", "Run Detect Clouds before spawning."); return } spawnCharacters(segments, desiredCounts, selectedTemplateIds) }}>
              <Text style={styles.buttonText}>Apply & Spawn</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <View style={[styles.preview, { width: renderSize.w, height: renderSize.h }]} onLayout={(e) => { const w = e.nativeEvent.layout.width; const h = Math.round(w * 1.6); setRenderSize({ w, h }) }}>
          {imageUri ? (<RNImage source={{ uri: imageUri }} style={StyleSheet.absoluteFillObject as any} resizeMode="cover" />) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholder]}><Text style={styles.placeholderText}>Capture a portrait sky photo to begin</Text></View>
          )}

          {characters.filter(c => c.layer === "behind").map((c) => (<CharacterSprite key={c.id} c={c} bounds={renderSize} />))}

          {segments ? (
            <Svg width={renderSize.w} height={renderSize.h} viewBox={`0 0 ${renderSize.w} ${renderSize.h}`}>
              {segments.polygons.map((poly, idx) => {
                const d = poly.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p[0] * scale.sx} ${p[1] * scale.sy}`).join(" ") + " Z";
                return <Path key={idx} d={d} stroke="#00D1FF" strokeWidth={2} fill="rgba(0, 209, 255, 0.18)" />;
              })}
            </Svg>
          ) : null}

          {characters.filter(c => c.layer === "front").map((c) => (<CharacterSprite key={c.id} c={c} bounds={renderSize} />))}

          {loading ? (<View style={styles.loadingOverlay}><ActivityIndicator size="large" color="#fff" /></View>) : null}
        </View>

        <Text style={styles.help}>Character sizes now scale relative to cloud sizes for a more natural feel. Save/Load supported.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0b0f14" },
  container: { flex: 1, padding: 16, gap: 12 },
  title: { color: "#e5f1ff", fontSize: 22, fontWeight: "700", textAlign: "center" },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  button: { backgroundColor: "#1f2a44", paddingHorizontal: 12, paddingVertical: 12, borderRadius: 10 },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { color: "#EAF3FF", fontSize: 14, fontWeight: "600" },
  preview: { alignSelf: "center", backgroundColor: "#0f1624", borderRadius: 12, overflow: "hidden", justifyContent: "center", alignItems: "center" },
  placeholder: { justifyContent: "center", alignItems: "center" },
  placeholderText: { color: "#7b8da8" },
  loadingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "center", alignItems: "center" },
  error: { color: "#ff8888", textAlign: "center" },
  help: { color: "#9bb3cc", fontSize: 12, textAlign: "center" },
  character: { position: "absolute" },
  pickerPanel: { backgroundColor: "#0f1624", borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: "#1f2a44" },
  panelTitle: { color: "#e5f1ff", fontSize: 16, fontWeight: "700" },
  countRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  countItem: { backgroundColor: "#111b2b", padding: 8, borderRadius: 10, flex: 1, alignItems: "center" },
  countLabel: { color: "#c7d7ea", marginBottom: 4, textTransform: "capitalize" },
  stepperRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepperBtn: { backgroundColor: "#1f2a44", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  stepperText: { color: "#EAF3FF", fontWeight: "700" },
  countValue: { color: "#EAF3FF", minWidth: 20, textAlign: "center" },
  card: { backgroundColor: "#111b2b", padding: 10, borderRadius: 10, marginRight: 8, minWidth: 140 },
  cardActive: { borderWidth: 2, borderColor: "#3B82F6" },
  cardText: { color: "#EAF3FF", fontWeight: "700" },
  cardSub: { color: "#8AA7C4", fontSize: 12 },
  colorDot: { width: 12, height: 12, borderRadius: 6, marginBottom: 6 },
});