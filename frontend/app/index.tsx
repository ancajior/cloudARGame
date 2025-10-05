import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Dimensions, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View, Image as RNImage, ScrollView } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import Svg, { Path, G, Circle, Rect, Ellipse } from "react-native-svg";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, cancelAnimation } from "react-native-reanimated";

const EXPO_PUBLIC_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Polygon { points: number[][] }
interface GroupMeta { type?: string; angle?: number; aspect?: number; center?: number[]; rail?: { p1: number[]; p2: number[] } | null }
interface Group { id: number; color: string; layer: number; polygon: Polygon; box: number[]; members: number[]; meta?: GroupMeta }
interface SegmentResponse { width: number; height: number; polygons: Polygon[]; boxes: number[][]; groups?: Group[] }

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
  rail?: { p1: { x: number; y: number }; p2: { x: number; y: number } } | null;
  spriteId?: string | null;
}

interface CharacterTemplate { id: string; name: string; kind: Personality; color: string; size?: number }

// Character library types (from backend)
interface CharacterPart { type: "circle" | "ellipse" | "rect" | "path"; props: Record<string, any> }
interface CharacterConfig { id: string; name: string; kind: string; default_size: number; color: string; parts: CharacterPart[]; created_at: string }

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

// Render library-based creature parts inside a 100x100 viewBox scaled to size
const CreatureSvg: React.FC<{ cfg?: CharacterConfig | null; size: number; fallbackColor: string }>
= ({ cfg, size, fallbackColor }) => {
  if (!cfg || !cfg.parts || cfg.parts.length === 0) {
    return (
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Circle cx={50} cy={50} r={46} fill={fallbackColor} />
        <Circle cx={40} cy={42} r={8} fill="#fff" />
        <Circle cx={60} cy={42} r={8} fill="#fff" />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      {cfg.parts.map((p, idx) => {
        if (p.type === "circle") { const { cx, cy, r, fill, stroke, strokeWidth } = p.props; return <Circle key={idx} cx={cx} cy={cy} r={r} fill={fill || cfg.color} stroke={stroke} strokeWidth={strokeWidth} /> }
        if (p.type === "ellipse") { const { cx, cy, rx, ry, fill, stroke, strokeWidth } = p.props; return <Ellipse key={idx} cx={cx} cy={cy} rx={rx} ry={ry} fill={fill || cfg.color} stroke={stroke} strokeWidth={strokeWidth} /> }
        if (p.type === "rect") { const { x, y, width, height, rx, ry, fill, stroke, strokeWidth } = p.props; return <Rect key={idx} x={x} y={y} width={width} height={height} rx={rx} ry={ry} fill={fill || cfg.color} stroke={stroke} strokeWidth={strokeWidth} /> }
        if (p.type === "path") { const { d, fill, stroke, strokeWidth } = p.props; return <Path key={idx} d={d} fill={fill || cfg.color} stroke={stroke} strokeWidth={strokeWidth} /> }
        return null;
      })}
    </Svg>
  );
};

// Character sprite with behaviors including rail-based motion
const CharacterSprite: React.FC<{ c: Character; bounds: { w: number; h: number }; cfg?: CharacterConfig | null }>
= ({ c, bounds, cfg }) => {
  const x = useSharedValue(c.startX); const y = useSharedValue(c.startY); const scale = useSharedValue(1);
  useEffect(() => () => { cancelAnimation(x); cancelAnimation(y); cancelAnimation(scale); }, []);
  useEffect(() => {
    const m = 12; const maxX = Math.max(m, bounds.w - c.size - m); const maxY = Math.max(m, bounds.h - c.size - m);

    if (c.rail) {
      // Move back and forth along rail
      const { p1, p2 } = c.rail;
      x.value = withRepeat(withTiming(clamp(p2.x, m, maxX), { duration: 2000, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(clamp(p2.y, m, maxY), { duration: 2000, easing: Easing.inOut(Easing.quad) }), -1, true);
      return;
    }

    if (c.kind === "shy") {
      let tx = clamp(c.startX + 8, m, maxX), ty = clamp(c.startY + 6, m, maxY);
      if (c.avoid) { const dx = c.startX - c.avoid.x; const dy = c.startY - c.avoid.y; const len = Math.max(1, Math.hypot(dx, dy)); tx = clamp(c.startX + (dx / len) * 24, m, maxX); ty = clamp(c.startY + (dy / len) * 18, m, maxY) }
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
  }, [bounds.w, bounds.h, c.attractor, c.avoid, c.hopA, c.hopB, c.rail]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  return (
    <Animated.View style={[styles.character, { width: c.size, height: c.size }, style]}>
      <CreatureSvg cfg={cfg} size={c.size} fallbackColor={c.color} />
    </Animated.View>
  )
};

export default function Index() {
  const win = Dimensions.get("window");
  const [renderSize, setRenderSize] = useState<{ w: number; h: number }>({ w: win.width, h: win.height });

  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentResponse | null>(null);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Panels and toggles
  const [showCloudPanel, setShowCloudPanel] = useState(false);
  const [showCharPanel, setShowCharPanel] = useState(false);
  const [showLibraryPanel, setShowLibraryPanel] = useState(false);
  const [showOutlines, setShowOutlines] = useState(true);

  const [desiredCounts, setDesiredCounts] = useState<Record<Personality, number>>({ shy: 1, adventurous: 1, courageous: 1, ferocious: 0 });
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<string[]>([]);

  // Character library
  const [library, setLibrary] = useState<CharacterConfig[]>([]);

  const scale = useMemo(() => { if (!segments) return { sx: 1, sy: 1 }; return { sx: renderSize.w / segments.width, sy: renderSize.h / segments.height } }, [renderSize, segments]);

  const requestPermissions = useCallback(async () => {
    if (Platform.OS !== "web") {
      const cam = await ImagePicker.requestCameraPermissionsAsync();
      const lib = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (cam.status !== "granted" || lib.status !== "granted") Alert.alert("Permissions required", "Camera and media permissions are needed.");
    }
  }, []);
  useEffect(() => { requestPermissions(); }, [requestPermissions]);

  // Load character library
  const loadLibrary = useCallback(async () => {
    try {
      const r = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/characters`);
      if (r.ok) { const arr = await r.json(); setLibrary(arr) }
    } catch (e) { /* ignore for now */ }
  }, []);
  useEffect(() => { loadLibrary(); }, [loadLibrary]);

  const seedLibrary = useCallback(async () => {
    // Add a few whimsical sky-creature presets (normalized 100x100 coords)
    const presets: Omit<CharacterConfig, "id" | "created_at">[] = [
      { name: "Sky Sprite", kind: "adventurous", default_size: 26, color: "#7DD3FC", parts: [
        { type: "ellipse", props: { cx: 50, cy: 58, rx: 24, ry: 18, fill: "#7DD3FC" } },
        { type: "circle", props: { cx: 40, cy: 45, r: 6, fill: "#fff" } },
        { type: "circle", props: { cx: 60, cy: 45, r: 6, fill: "#fff" } },
        { type: "path", props: { d: "M20 60 Q 50 30 80 60", stroke: "#A5F3FC", strokeWidth: 3, fill: "none" } },
      ] },
      { name: "Cloud Dragon", kind: "ferocious", default_size: 30, color: "#C4B5FD", parts: [
        { type: "path", props: { d: "M20 60 C 30 40, 70 40, 80 60 C 70 80, 30 80, 20 60 Z", fill: "#C4B5FD" } },
        { type: "circle", props: { cx: 35, cy: 55, r: 4, fill: "#fff" } },
        { type: "circle", props: { cx: 65, cy: 55, r: 4, fill: "#fff" } },
      ] },
      { name: "Nimbus Guardian", kind: "courageous", default_size: 28, color: "#93C5FD", parts: [
        { type: "rect", props: { x: 28, y: 36, width: 44, height: 36, rx: 12, ry: 12, fill: "#93C5FD" } },
        { type: "path", props: { d: "M28 54 L72 54", stroke: "#BFDBFE", strokeWidth: 3, fill: "none" } },
        { type: "circle", props: { cx: 44, cy: 46, r: 4, fill: "#fff" } },
        { type: "circle", props: { cx: 56, cy: 46, r: 4, fill: "#fff" } },
      ] },
      { name: "Cumulus Friend", kind: "shy", default_size: 22, color: "#FDE68A", parts: [
        { type: "ellipse", props: { cx: 50, cy: 55, rx: 22, ry: 16, fill: "#FDE68A" } },
        { type: "circle", props: { cx: 45, cy: 52, r: 3, fill: "#fff" } },
        { type: "circle", props: { cx: 55, cy: 52, r: 3, fill: "#fff" } },
      ] },
    ];
    try {
      for (const p of presets) {
        await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/characters`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
      }
      await loadLibrary();
      Alert.alert("Library seeded", "Added a few magical sky creatures.");
    } catch (e: any) { Alert.alert("Seed failed", e?.message || "Unable to seed library.") }
  }, [loadLibrary]);

  const ensurePortrait = useCallback(async (asset: ImagePicker.ImagePickerAsset) => {
    try {
      const w = asset.width ?? 0; const h = asset.height ?? 0;
      if (w > h && asset.uri) { const result = await manipulateAsync(asset.uri, [{ rotate: 90 }], { compress: 0.8, format: SaveFormat.JPEG, base64: true }); return { uri: result.uri, base64: result.base64 ?? null } }
      if (asset.uri) { const result = await manipulateAsync(asset.uri, [], { compress: 0.8, format: SaveFormat.JPEG, base64: true }); return { uri: result.uri, base64: result.base64 ?? null } }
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
        setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false);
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
        setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false);
      }
    } catch (e: any) { setError(e?.message || "Failed to take photo") }
  }, [ensurePortrait]);

  const segment = useCallback(async () => {
    if (!imageBase64) return; if (!EXPO_PUBLIC_BACKEND_URL) { setError("Backend URL missing"); return }
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/segment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: imageBase64 }) });
      if (!res.ok) { const txt = await res.text(); throw new Error(`Segmentation failed: ${res.status} ${txt}`) }
      const json: SegmentResponse = await res.json(); setSegments(json);
      setShowCloudPanel(false); setShowCharPanel(false); setShowLibraryPanel(false);
      spawnCharacters(json, desiredCounts, selectedTemplateIds);
    } catch (e: any) { setError(e?.message || "Segmentation error") } finally { setLoading(false) }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, desiredCounts, selectedTemplateIds, renderSize.w, renderSize.h]);

  const sizeFromBox = useCallback((kind: Personality, box: number[] | null) => {
    const minPx = 16; const maxPx = Math.max(40, Math.floor(renderSize.w * 0.14));
    const ratioMap: Record<Personality, number> = { shy: 0.08, adventurous: 0.1, courageous: 0.1, ferocious: 0.12 };
    const ratio = ratioMap[kind];
    if (!box) return clamp(Math.floor((renderSize.w * ratio) * 0.6), minPx, maxPx);
    const w = Math.max(1, box[2]); const h = Math.max(1, box[3]); const base = Math.min(w, h) * ratio; return clamp(Math.floor(base), minPx, maxPx);
  }, [renderSize.w]);

  function findGroupFor(kind: Personality, groups: Group[]): Group | null {
    if (!groups || groups.length === 0) return null;
    if (kind === "adventurous") {
      // prefer slides or platforms
      const slide = groups.find(g => g.meta?.type === "slide"); if (slide) return slide;
      const platform = groups.find(g => g.meta?.type === "platform"); if (platform) return platform;
    } else if (kind === "shy") {
      const hideout = groups.find(g => g.meta?.type === "hideout"); if (hideout) return hideout;
    } else if (kind === "courageous") {
      // choose central group
      return groups[Math.floor(groups.length / 2)] || groups[0];
    } else if (kind === "ferocious") {
      // pick largest area group
      const sorted = [...groups].sort((a,b) => (a.box[2]*a.box[3]) < (b.box[2]*b.box[3]) ? 1 : -1);
      return sorted[0];
    }
    return groups[0];
  }

  function spawnCharacters(seg: SegmentResponse, counts: Record<Personality, number>, templateIds: string[]) {
    const sx = (renderSize.w / seg.width) || 1; const sy = (renderSize.h / seg.height) || 1;
    const scaledBoxes = (seg.boxes || []).map(b => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]);
    const groups = (seg.groups || []).map(g => ({ ...g, box: [g.box[0]*sx, g.box[1]*sy, g.box[2]*sx, g.box[3]*sy], meta: g.meta ? {
      ...g.meta,
      rail: g.meta.rail ? { p1: [g.meta.rail.p1[0]*sx, g.meta.rail.p1[1]*sy], p2: [g.meta.rail.p2[0]*sx, g.meta.rail.p2[1]*sy] } : null,
    } : undefined }));

    const randomBox = () => pick(scaledBoxes, scaledBoxes[0] || [renderSize.w*0.3, renderSize.h*0.3, 80, 40]);

    const ferociousSpawns: { x: number; y: number }[] = [];

    const makeBase = (kind: Personality, idx: number): Character => {
      const colorMap: Record<Personality, string> = { shy: "#A0AEC0", adventurous: "#4ADE80", courageous: "#60A5FA", ferocious: "#F87171" };
      const g = findGroupFor(kind, groups as Group[]);
      let boxForKind: number[] | null = null; let spawn = { x: renderSize.w * 0.3, y: renderSize.h * 0.3 };
      let rail: Character["rail"] = null;
      if (g) {
        boxForKind = g.box as any;
        // use rail if platform/slide
        if (g.meta?.rail) {
          rail = { p1: { x: g.meta.rail.p1[0], y: g.meta.rail.p1[1] }, p2: { x: g.meta.rail.p2[0], y: g.meta.rail.p2[1] } };
          spawn = { x: rail.p1.x, y: rail.p1.y };
        } else {
          const c = { x: g.box[0] + g.box[2]/2, y: g.box[1] + g.box[3]/2 };
          spawn = c;
        }
      } else {
        boxForKind = randomBox(); spawn = centerOfBox(boxForKind);
      }

      const size = sizeFromBox(kind, boxForKind);
      const c: Character = { id: `${kind}-${Date.now()}-${idx}`, kind, color: colorMap[kind], size, startX: clamp(spawn.x - size/2, 12, renderSize.w - size - 12), startY: clamp(spawn.y - size/2, 12, renderSize.h - size - 12), layer: kind === "shy" ? "behind" : "front", attractor: null, avoid: null, hopA: null, hopB: null, rail, spriteId: null };

      if (kind === "adventurous" && g && g.meta?.rail) {
        // hop along the rail extremes
        c.hopA = { x: c.startX, y: c.startY };
        c.hopB = { x: clamp(g.meta.rail.p2[0] - size/2, 12, renderSize.w - size - 12), y: clamp(g.meta.rail.p2[1] - size/2, 12, renderSize.h - size - 12) };
      }
      if (kind === "ferocious") { ferociousSpawns.push({ x: c.startX, y: c.startY }) }
      return c;
    };

    const list: Character[] = [];
    (Object.keys(counts) as Personality[]).forEach((k) => { for (let i = 0; i < counts[k]; i += 1) list.push(makeBase(k, i)) });

    const selected = MAGICAL_TEMPLATES.filter(t => templateIds.includes(t.id));
    selected.forEach((t, i) => { const base = makeBase(t.kind, i + 1000); const foundCfg = library.find(L => L.name.toLowerCase().includes(t.name.split(" ")[0].toLowerCase()) || L.name.toLowerCase().includes(t.id)); list.push({ ...base, color: t.color, name: t.name, id: `${t.id}-${Date.now()}`, spriteId: foundCfg?.id || null }) });

    const primaryFoe = ferociousSpawns[0] || null;
    list.forEach((c) => { if (c.kind === "courageous" && primaryFoe) c.attractor = { x: primaryFoe.x, y: primaryFoe.y }; if (c.kind === "shy" && primaryFoe) c.avoid = { x: primaryFoe.x, y: primaryFoe.y } });

    setCharacters(list);
  }

  const cfgFor = (c: Character): CharacterConfig | null => {
    if (!c.spriteId) return null; const found = library.find(L => L.id === c.spriteId); return found || null;
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        {/* Top controls */}
        <View style={styles.row}>
          <TouchableOpacity style={styles.button} onPress={takePhoto}><Text style={styles.buttonText}>Take</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={pickFromLibrary}><Text style={styles.buttonText}>Pick</Text></TouchableOpacity>
          <TouchableOpacity style={[styles.button, !imageBase64 ? styles.buttonDisabled : null]} onPress={segment} disabled={!imageBase64 || loading}><Text style={styles.buttonText}>{loading ? "Detecting..." : "Detect"}</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={() => { setShowCloudPanel(v => !v); setShowOutlines(true); }}><Text style={styles.buttonText}>Clouds</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={() => setShowCharPanel(v => !v)}><Text style={styles.buttonText}>Characters</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={() => setShowLibraryPanel(v => !v)}><Text style={styles.buttonText}>Library</Text></TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={() => setShowOutlines(v => !v)}><Text style={styles.buttonText}>{showOutlines ? "Outlines On" : "Outlines Off"}</Text></TouchableOpacity>
        </View>

        {/* Cloud groups panel */}
        {showCloudPanel && segments ? (
          <View style={styles.panelBox}>
            <Text style={styles.panelTitle}>Detected Cloud Groups</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {(segments.groups || []).map(g => (
                <View key={g.id} style={[styles.groupPill, { borderColor: g.color }]}> 
                  <View style={[styles.colorDot, { backgroundColor: g.color }]} />
                  <Text style={styles.cardText}>Group {g.id} • {g.meta?.type || 'blob'} • Layer {g.layer}</Text>
                </View>
              ))}
            </ScrollView>
          </View>
        ) : null}

        {/* Character selection panel */}
        {showCharPanel ? (
          <View style={styles.panelBox}>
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

        {/* Library panel */}
        {showLibraryPanel ? (
          <View style={styles.panelBox}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={styles.panelTitle}>Character Library</Text>
              <TouchableOpacity style={styles.button} onPress={seedLibrary}><Text style={styles.buttonText}>Seed</Text></TouchableOpacity>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {library.map(cfg => (
                <View key={cfg.id} style={[styles.card, { alignItems: 'center' }] }>
                  <CreatureSvg cfg={cfg} size={36} fallbackColor={cfg.color} />
                  <Text style={styles.cardText}>{cfg.name}</Text>
                  <Text style={styles.cardSub}>{cfg.kind}</Text>
                </View>
              ))}
            </ScrollView>
            <Text style={styles.cardSub}>Selected magical characters will use matching library sprites when names overlap (e.g., Dragon → Cloud Dragon).</Text>
          </View>
        ) : null}

        {/* Full-screen canvas */}
        <View style={styles.canvas} onLayout={(e) => { setRenderSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height }); }}>
          {imageUri ? (
            <RNImage source={{ uri: imageUri }} style={StyleSheet.absoluteFillObject as any} resizeMode="cover" />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
              <Text style={styles.placeholderText}>Capture a sky photo to begin</Text>
            </View>
          )}

          {/* Behind characters */}
          {characters.filter(c => c.layer === "behind").map((c) => (
            <CharacterSprite key={c.id} c={c} bounds={renderSize} cfg={cfgFor(c)} />
          ))}

          {/* Group/polygon outlines with rails */}
          {showOutlines && segments?.groups && segments.groups.length > 0 ? (
            <Svg width={renderSize.w} height={renderSize.h} viewBox={`0 0 ${renderSize.w} ${renderSize.h}`}>
              {segments.groups.map((g) => {
                const d = g.polygon.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0] * scale.sx} ${p[1] * scale.sy}`).join(' ') + ' Z';
                const rail = g.meta?.rail;
                return (
                  <G key={`g-${g.id}`}>
                    <Path d={d} stroke={g.color} strokeWidth={3} fill={g.color + '22'} />
                    {rail ? (
                      <Path d={`M ${rail.p1[0]*scale.sx} ${rail.p1[1]*scale.sy} L ${rail.p2[0]*scale.sx} ${rail.p2[1]*scale.sy}`} stroke={g.color} strokeDasharray="6 4" strokeWidth={3} />
                    ) : null}
                  </G>
                );
              })}
            </Svg>
          ) : showOutlines && segments ? (
            <Svg width={renderSize.w} height={renderSize.h} viewBox={`0 0 ${renderSize.w} ${renderSize.h}`}>
              {segments.polygons.map((poly, idx) => {
                const d = poly.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0] * scale.sx} ${p[1] * scale.sy}`).join(' ') + ' Z';
                return <Path key={`p-${idx}`} d={d} stroke="#00D1FF" strokeWidth={3} fill="rgba(255,255,255,0.06)" />;
              })}
            </Svg>
          ) : null}

          {/* Front characters */}
          {characters.filter(c => c.layer === "front").map((c) => (
            <CharacterSprite key={c.id} c={c} bounds={renderSize} cfg={cfgFor(c)} />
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
  colorDot: { width: 12, height: 12, borderRadius: 6, marginRight: 6 },
  groupPill: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, borderWidth: 1, marginRight: 8 },
  canvas: { flex: 1, borderRadius: 12, overflow: "hidden", backgroundColor: "#0f1624" },
  placeholder: { justifyContent: "center", alignItems: "center" },
  placeholderText: { color: "#7b8da8" },
  loadingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.35)", justifyContent: "center", alignItems: "center" },
  character: { position: "absolute" },
});