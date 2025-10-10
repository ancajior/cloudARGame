import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Dimensions, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View, Image as RNImage } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import Svg, { Path, G, Circle, Text as SvgText } from "react-native-svg";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, cancelAnimation } from "react-native-reanimated";

const EXPO_PUBLIC_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Polygon { points: number[][] }
interface GroupMeta { type?: string; angle?: number; aspect?: number; center?: number[]; rail?: { p1: number[]; p2: number[] } | null; object_label?: string | null; match_score?: number; trace_points?: number[][] | null }
interface Group { id: number; color: string; layer: number; polygon: Polygon; box: number[]; members: number[]; meta?: GroupMeta }
interface SegmentResponse { width: number; height: number; polygons: Polygon[]; boxes: number[][]; groups?: Group[] }

type Personality = "shy" | "adventurous" | "courageous" | "ferocious";
interface Character { id: string; kind: Personality; color: string; size: number; startX: number; startY: number; layer: "behind" | "front"; name?: string; attractor?: { x: number; y: number } | null; avoid?: { x: number; y: number } | null; hopA?: { x: number; y: number } | null; hopB?: { x: number; y: number } | null; rail?: { p1: { x: number; y: number }; p2: { x: number; y: number } } | null }

function pick<T>(arr: T[], fallback: T): T { return arr.length ? arr[Math.floor(Math.random() * arr.length)] : fallback }
function centerOfBox(b: number[]) { const [x, y, w, h] = b; return { x: x + w / 2, y: y + h / 2 } }
function topOfBox(b: number[]) { const [x, y, w] = b; return { x: x + w / 2, y: y } }
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

// Character sprite (simple cute creature)
const CharacterSprite: React.FC<{ c: Character; bounds: { w: number; h: number } }>= ({ c, bounds }) => {
  const x = useSharedValue(c.startX); const y = useSharedValue(c.startY); const scale = useSharedValue(1);
  useEffect(() => () => { cancelAnimation(x); cancelAnimation(y); cancelAnimation(scale); }, []);
  useEffect(() => {
    const m = 6; const maxX = Math.max(m, bounds.w - c.size - m); const maxY = Math.max(m, bounds.h - c.size - m);
    if (c.rail) {
      const { p1, p2 } = c.rail;
      x.value = withRepeat(withTiming(clamp(p2.x, m, maxX), { duration: 1800, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(clamp(p2.y, m, maxY), { duration: 1800, easing: Easing.inOut(Easing.quad) }), -1, true);
      return;
    }
    if (c.kind === "shy") {
      let tx = clamp(c.startX + 8, m, maxX), ty = clamp(c.startY + 6, m, maxY);
      if (c.avoid) { const dx = c.startX - c.avoid.x; const dy = c.startY - c.avoid.y; const len = Math.max(1, Math.hypot(dx, dy)); tx = clamp(c.startX + (dx/len) * 20, m, maxX); ty = clamp(c.startY + (dy/len) * 16, m, maxY) }
      x.value = withRepeat(withTiming(tx, { duration: 2400, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(ty, { duration: 2600, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "ferocious") {
      x.value = withRepeat(withTiming(maxX, { duration: 2400, easing: Easing.inOut(Easing.cubic) }), -1, true);
      y.value = withRepeat(withTiming(clamp(c.startY + 10, m, maxY), { duration: 2000, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.15, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "adventurous") {
      const A = c.hopA || { x: clamp(c.startX + 40, m, maxX), y: clamp(c.startY - 60, m, maxY) };
      const B = c.hopB || { x: clamp(c.startX + 120, m, maxX), y: clamp(c.startY - 60, m, maxY) };
      x.value = withRepeat(withTiming(B.x, { duration: 1600, easing: Easing.inOut(Easing.quad) }), -1, true);
      const jumpTop = clamp(Math.min(A.y, B.y) - 20, m, maxY);
      y.value = withRepeat(withTiming(jumpTop, { duration: 800, easing: Easing.out(Easing.cubic) }), -1, true);
      scale.value = withRepeat(withTiming(1.1, { duration: 800, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "courageous") {
      const target = c.attractor || { x: clamp(c.startX + 18, m, maxX), y: clamp(c.startY + 10, m, maxY) };
      x.value = withRepeat(withTiming(target.x, { duration: 700, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(clamp(target.y + 6, m, maxY), { duration: 700, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.18, { duration: 650, easing: Easing.inOut(Easing.back(1.2)) }), -1, true);
    }
  }, [bounds.w, bounds.h, c.attractor, c.avoid, c.hopA, c.hopB, c.rail]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return (
    <Animated.View style={[styles.character, { width: c.size, height: c.size }, style]}>
      <Svg width={c.size} height={c.size} viewBox={`0 0 ${c.size} ${c.size}`}>
        <G>
          <Circle cx={c.size/2} cy={c.size/2} r={(c.size/2)-2} fill={c.color} />
          <Circle cx={c.size*0.42} cy={c.size*0.44} r={Math.max(1.5, c.size*0.08)} fill="#fff" />
          <Circle cx={c.size*0.58} cy={c.size*0.44} r={Math.max(1.5, c.size*0.08)} fill="#fff" />
        </G>
      </Svg>
    </Animated.View>
  );
};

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
  const [showOutlines, setShowOutlines] = useState(true);
  const [showObjectTraces, setShowObjectTraces] = useState(true);
  const [showObjectLabels, setShowObjectLabels] = useState(true);
  const [sensitivity, setSensitivity] = useState<'tiny'|'normal'|'aggressive'>('normal');
  const [showCharacters, setShowCharacters] = useState(true);

  const [desiredCounts] = useState<Record<Personality, number>>({ shy: 1, adventurous: 1, courageous: 1, ferocious: 0 });

  const computeStage = useCallback((canvasW: number, canvasH: number, imgW?: number, imgH?: number) => {
    if (!imgW || !imgH) return { x: 0, y: 0, w: canvasW, h: canvasH };
    const s = Math.min(canvasW / imgW, canvasH / imgH);
    const w = Math.max(1, Math.floor(imgW * s));
    const h = Math.max(1, Math.floor(imgH * s));
    const x = Math.floor((canvasW - w) / 2);
    const y = Math.floor((canvasH - h) / 2);
    return { x, y, w, h };
  }, []);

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

  const takePhoto = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchCameraAsync({ quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
        setShowCloudPanel(false);
        const st = computeStage(canvas.w, canvas.h, portrait.w, portrait.h); setStage(st);
      }
    } catch (e: any) { setError(e?.message || "Failed to take photo") }
  }, [ensurePortrait, canvas, computeStage]);

  const pickFromLibrary = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.9, base64: true, exif: true });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null); setImageBase64(portrait.base64 || null); setSegments(null); setCharacters([]);
        setShowCloudPanel(false);
        const st = computeStage(canvas.w, canvas.h, portrait.w, portrait.h); setStage(st);
      }
    } catch (e: any) { setError(e?.message || "Failed to pick image") }
  }, [ensurePortrait, canvas, computeStage]);

  const sizeFromBox = useCallback((kind: Personality, box: number[] | null, st: { w: number; h: number }, seg?: SegmentResponse) => {
    const minPx = 14; const maxPx = Math.max(40, Math.floor(st.w * 0.14));
    const ratioMap: Record<Personality, number> = { shy: 0.08, adventurous: 0.1, courageous: 0.1, ferocious: 0.12 };
    const ratio = ratioMap[kind];
    if (!box || !seg) return clamp(Math.floor((st.w * ratio) * 0.6), minPx, maxPx);
    const sx = st.w / seg.width; const sy = st.h / seg.height;
    const w = Math.max(1, box[2] * sx); const h = Math.max(1, box[3] * sy);
    const base = Math.min(w, h) * ratio; return clamp(Math.floor(base), minPx, maxPx);
  }, []);

  const findGroupFor = (kind: Personality, groups: Group[]): Group | null => {
    if (!groups || groups.length === 0) return null;
    if (kind === "adventurous") return groups.find(g => g.meta?.type === "slide") || groups.find(g => g.meta?.type === "platform") || groups[0];
    if (kind === "shy") return groups.find(g => g.meta?.type === "hideout") || groups[0];
    if (kind === "courageous") return groups[Math.floor(groups.length / 2)] || groups[0];
    if (kind === "ferocious") return [...groups].sort((a,b)=> (b.box[2]*b.box[3]) - (a.box[2]*a.box[3]))[0];
    return groups[0];
  };

  const spawnCharacters = (seg: SegmentResponse, counts: Record<Personality, number>, st: { x: number; y: number; w: number; h: number }) => {
    const sx = st.w / seg.width; const sy = st.h / seg.height;
    const groups = (seg.groups || []).map(g => ({ ...g }));
    const list: Character[] = [];
    const ferociousSpawns: { x: number; y: number }[] = [];

    (Object.keys(counts) as Personality[]).forEach((kind) => {
      const cN = counts[kind];
      for (let i = 0; i < cN; i += 1) {
        const g = findGroupFor(kind, groups as Group[]);
        let imgBox: number[] | null = g ? g.box : null;
        let spawnImg = { x: seg.width * 0.3, y: seg.height * 0.3 };
        let rail: Character["rail"] = null;
        if (g) {
          if (g.meta?.rail) {
            rail = { p1: { x: g.meta.rail.p1[0]*sx, y: g.meta.rail.p1[1]*sy }, p2: { x: g.meta.rail.p2[0]*sx, y: g.meta.rail.p2[1]*sy } };
            spawnImg = { x: g.meta.rail.p1[0], y: g.meta.rail.p1[1] };
          } else {
            spawnImg = { x: g.box[0] + g.box[2]/2, y: g.box[1] + g.box[3]/2 };
          }
        }
        const size = sizeFromBox(kind, imgBox, st, seg);
        const spawnStage = { x: spawnImg.x * sx, y: spawnImg.y * sy };
        const base: Character = {
          id: `${kind}-${Date.now()}-${i}`,
          kind,
          color: kind === 'ferocious' ? '#F87171' : kind === 'courageous' ? '#60A5FA' : kind === 'adventurous' ? '#4ADE80' : '#A0AEC0',
          size,
          startX: clamp(spawnStage.x - size/2, 6, st.w - size - 6),
          startY: clamp(spawnStage.y - size/2, 6, st.h - size - 6),
          layer: kind === 'shy' ? 'behind' : 'front',
          attractor: null,
          avoid: null,
          hopA: null,
          hopB: null,
          rail,
        };
        if (kind === 'adventurous' && g?.meta?.rail) {
          base.hopA = { x: base.startX, y: base.startY };
          base.hopB = { x: clamp(g.meta.rail.p2[0]*sx - size/2, 6, st.w - size - 6), y: clamp(g.meta.rail.p2[1]*sy - size/2, 6, st.h - size - 6) };
        }
        if (kind === 'ferocious') ferociousSpawns.push({ x: base.startX, y: base.startY });
        list.push(base);
      }
    });

    const primaryFoe = ferociousSpawns[0] || null;
    list.forEach((c) => {
      if (c.kind === 'courageous' && primaryFoe) c.attractor = { x: primaryFoe.x, y: primaryFoe.y };
      if (c.kind === 'shy' && primaryFoe) c.avoid = { x: primaryFoe.x, y: primaryFoe.y };
    });

    setCharacters(list);
  };

  const segment = useCallback(async (opts?: { keepCloudPanelOpen?: boolean }) => {
    if (!imageBase64) return; if (!EXPO_PUBLIC_BACKEND_URL) { setError("Backend URL missing"); return }
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/segment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: imageBase64, sensitivity }) });
      if (!res.ok) { const txt = await res.text(); throw new Error(`Segmentation failed: ${res.status} ${txt}`) }
      const json: SegmentResponse = await res.json(); setSegments(json);
      const st = computeStage(canvas.w, canvas.h, json.width, json.height); setStage(st);
      if (!opts?.keepCloudPanelOpen) { setShowCloudPanel(false); }
      // Enable characters: spawn after each detect
      if (showCharacters) spawnCharacters(json, desiredCounts, st);
    } catch (e: any) { setError(e?.message || "Segmentation error") } finally { setLoading(false) }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, canvas, computeStage, sensitivity, showCharacters, desiredCounts]);

  useEffect(() => { if (imageBase64) segment({ keepCloudPanelOpen: true }); }, [sensitivity]);

  // Outlines renderer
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
                {trace ? (<Path d={`M ${trace.map((p)=>`${p[0]} ${p[1]}`).join(' L ') } Z`} stroke="#FFFFFF" strokeDasharray="4 3" strokeOpacity={0.95} strokeWidth={2.5} fill="none" />) : null}
                {obj ? (<SvgText x={(g.meta?.center?.[0] || 0) + 6} y={(g.meta?.center?.[1] || 0) + 6} fill="#FFFFFF" fontSize={14} fontWeight="700">{obj}</SvgText>) : null}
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
          <TouchableOpacity style={styles.button} onPress={() => setShowCharacters(v => !v)}><Text style={styles.buttonText}>{showCharacters ? 'Hide Chars' : 'Show Chars'}</Text></TouchableOpacity>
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

        <View style={styles.canvas} onLayout={(e) => { const cw = e.nativeEvent.layout.width, ch = e.nativeEvent.layout.height; const st = computeStage(cw, ch, segments?.width, segments?.height); setCanvas({ w: cw, h: ch }); setStage(st); }}>
          {imageUri ? (
            <RNImage source={{ uri: imageUri }} style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} resizeMode="stretch" />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
              <Text style={styles.placeholderText}>Capture a sky photo to begin</Text>
            </View>
          )}

          {/* Behind characters */}
          {showCharacters && characters.filter(c => c.layer === 'behind').map(c => (
            <View key={c.id} style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} pointerEvents="none">
              <CharacterSprite c={c} bounds={{ w: stage.w, h: stage.h }} />
            </View>
          ))}

          {/* Outlines and traces */}
          <View style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} pointerEvents="none">
            {renderGroupOutlines()}
          </View>

          {/* Front characters */}
          {showCharacters && characters.filter(c => c.layer === 'front').map(c => (
            <View key={c.id} style={{ position: 'absolute', left: stage.x, top: stage.y, width: stage.w, height: stage.h }} pointerEvents="none">
              <CharacterSprite c={c} bounds={{ w: stage.w, h: stage.h }} />
            </View>
          ))}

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
  character: { position: "absolute" },
});