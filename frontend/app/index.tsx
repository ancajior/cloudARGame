import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Dimensions, Platform, SafeAreaView, StyleSheet, Text, TouchableOpacity, View, Image as RNImage } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import Svg, { Path, Circle, G } from "react-native-svg";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming, Easing, cancelAnimation } from "react-native-reanimated";

const EXPO_PUBLIC_BACKEND_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Polygon {
  points: number[][]; // [x,y][]
}

interface SegmentResponse {
  width: number;
  height: number;
  polygons: Polygon[];
  boxes: number[][]; // [x,y,w,h]
}

// Character personalities
 type Personality = "shy" | "adventurous" | "courageous" | "ferocious";
 interface Character {
   id: string;
   kind: Personality;
   color: string;
   size: number;
   startX: number;
   startY: number;
   layer: "behind" | "front"; // shy goes behind clouds
 }

function pick<T>(arr: T[], fallback: T): T {
  if (!arr.length) return fallback;
  return arr[Math.floor(Math.random() * arr.length)];
}

function centerOfBox(b: number[]) {
  const [x, y, w, h] = b;
  return { x: x + w / 2, y: y + h / 2 };
}

function topOfBox(b: number[]) {
  const [x, y, w] = b;
  return { x: x + w / 2, y: y };
}

// A sprite that animates based on personality
const CharacterSprite: React.FC<{
  c: Character;
  bounds: { w: number; h: number };
  boxes: number[][]; // scaled boxes in render coordinates
}> = ({ c, bounds }) => {
  const x = useSharedValue(c.startX);
  const y = useSharedValue(c.startY);
  const scale = useSharedValue(1);

  useEffect(() => {
    // Clear on unmount
    return () => {
      cancelAnimation(x);
      cancelAnimation(y);
      cancelAnimation(scale);
    };
  }, []);

  useEffect(() => {
    const margin = 12;
    const maxX = Math.max(margin, bounds.w - c.size - margin);
    const maxY = Math.max(margin, bounds.h - c.size - margin);

    if (c.kind === "shy") {
      // Small gentle drift, stays mostly hidden behind overlay later
      x.value = withRepeat(withTiming(Math.min(maxX, Math.max(margin, c.startX + 8)), { duration: 2400, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(Math.min(maxY, Math.max(margin, c.startY + 6)), { duration: 2800, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "ferocious") {
      // Patrol left-right across the scene, slight roar pulse
      x.value = withRepeat(withTiming(maxX, { duration: 2600, easing: Easing.inOut(Easing.cubic) }), -1, true);
      y.value = withRepeat(withTiming(Math.min(maxY, Math.max(margin, c.startY + 10)), { duration: 2200, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.15, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "adventurous") {
      // Repeated jumps from a high ground (simulate bounce)
      const jumpTop = Math.max(margin, c.startY - 70);
      const jumpBottom = Math.min(maxY, c.startY + 10);
      x.value = withRepeat(withTiming(Math.min(maxX, Math.max(margin, c.startX + 60)), { duration: 2400, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(jumpTop, { duration: 800, easing: Easing.out(Easing.cubic) }), -1, true);
      // Add scale pop at peak
      scale.value = withRepeat(withTiming(1.1, { duration: 800, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else if (c.kind === "courageous") {
      // Seek and "fight" motion: quick dashes back and forth around a center
      const left = Math.max(margin, c.startX - 30);
      const right = Math.min(maxX, c.startX + 30);
      x.value = withRepeat(withTiming(right, { duration: 650, easing: Easing.inOut(Easing.quad) }), -1, true);
      y.value = withRepeat(withTiming(Math.min(maxY, Math.max(margin, c.startY + 8)), { duration: 700, easing: Easing.inOut(Easing.quad) }), -1, true);
      scale.value = withRepeat(withTiming(1.2, { duration: 650, easing: Easing.inOut(Easing.back(1.2)) }), -1, true);
    }
  }, [bounds.w, bounds.h]);

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { scale: scale.value },
    ],
  }));

  return (
    <Animated.View style={[styles.character, { width: c.size, height: c.size }, style]}>
      <Svg width={c.size} height={c.size}>
        <G>
          <Circle cx={c.size / 2} cy={c.size / 2} r={(c.size / 2) - 2} fill={c.color} />
          {/* eyes */}
          <Circle cx={c.size * 0.4} cy={c.size * 0.42} r={Math.max(1.5, c.size * 0.08)} fill="#fff" />
          <Circle cx={c.size * 0.6} cy={c.size * 0.42} r={Math.max(1.5, c.size * 0.08)} fill="#fff" />
        </G>
      </Svg>
    </Animated.View>
  );
};

export default function Index() {
  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerWidth = useRef(0);
  const containerHeight = useRef(0);

  const win = Dimensions.get("window");
  const initialW = Math.min(win.width - 32, 420);
  const [renderSize, setRenderSize] = useState<{ w: number; h: number }>({ w: initialW, h: Math.round(initialW * 1.6) }); // portrait aspect ~ 10:16

  const scale = useMemo(() => {
    if (!segments) return { sx: 1, sy: 1 };
    return {
      sx: renderSize.w / segments.width,
      sy: renderSize.h / segments.height,
    };
  }, [renderSize, segments]);

  const [characters, setCharacters] = useState<Character[]>([]);

  const requestPermissions = useCallback(async () => {
    if (Platform.OS !== "web") {
      const cam = await ImagePicker.requestCameraPermissionsAsync();
      const lib = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (cam.status !== "granted" || lib.status !== "granted") {
        Alert.alert("Permissions required", "Camera and media permissions are needed.");
      }
    }
  }, []);

  useEffect(() => {
    requestPermissions();
  }, [requestPermissions]);

  const ensurePortrait = useCallback(async (asset: ImagePicker.ImagePickerAsset) => {
    try {
      const w = asset.width ?? 0;
      const h = asset.height ?? 0;
      if (w > h && asset.uri) {
        const result = await manipulateAsync(
          asset.uri,
          [{ rotate: 90 }],
          { compress: 0.8, format: SaveFormat.JPEG, base64: true }
        );
        return { uri: result.uri, base64: result.base64 ?? null, width: result.width, height: result.height };
      }
      if (asset.uri) {
        const result = await manipulateAsync(
          asset.uri,
          [],
          { compress: 0.8, format: SaveFormat.JPEG, base64: true }
        );
        return { uri: result.uri, base64: result.base64 ?? null, width: result.width, height: result.height };
      }
    } catch (e) {
      return { uri: asset.uri ?? null, base64: asset.base64 ?? null, width: asset.width ?? 0, height: asset.height ?? 0 };
    }
    return { uri: asset.uri ?? null, base64: asset.base64 ?? null, width: asset.width ?? 0, height: asset.height ?? 0 };
  }, []);

  const pickFromLibrary = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.9,
        base64: true,
        exif: true,
      });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null);
        setImageBase64(portrait.base64 || null);
        setSegments(null);
        setCharacters([]);
      }
    } catch (e: any) {
      setError(e?.message || "Failed to pick image");
    }
  }, [ensurePortrait]);

  const takePhoto = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchCameraAsync({
        quality: 0.9,
        base64: true,
        exif: true,
      });
      if (!result.canceled && result.assets?.length) {
        const portrait = await ensurePortrait(result.assets[0]);
        setImageUri(portrait.uri || null);
        setImageBase64(portrait.base64 || null);
        setSegments(null);
        setCharacters([]);
      }
    } catch (e: any) {
      setError(e?.message || "Failed to take photo");
    }
  }, [ensurePortrait]);

  const segment = useCallback(async () => {
    if (!imageBase64) return;
    if (!EXPO_PUBLIC_BACKEND_URL) {
      setError("Backend URL missing");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${EXPO_PUBLIC_BACKEND_URL}/api/clouds/segment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: imageBase64 }),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Segmentation failed: ${res.status} ${txt}`);
      }
      const json: SegmentResponse = await res.json();
      setSegments(json);

      // Build scaled cloud boxes to spawn characters
      const sx = (renderSize.w / json.width) || 1;
      const sy = (renderSize.h / json.height) || 1;
      const scaledBoxes = (json.boxes || []).map(b => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]);
      const topBox = scaledBoxes.length ? scaledBoxes.reduce((a, b) => (a[1] < b[1] ? a : b)) : [renderSize.w * 0.25, 40, 80, 40];
      const randomBox = () => pick(scaledBoxes, topBox);

      const shySpawn = centerOfBox(randomBox());
      const advSpawnTop = topOfBox(topBox);
      const feroSpawn = topOfBox(pick(scaledBoxes, topBox));
      const courSpawn = { x: advSpawnTop.x + 30, y: advSpawnTop.y + 20 };

      const newChars: Character[] = [
        { id: "shy-1", kind: "shy", color: "#A0AEC0", size: 22, startX: shySpawn.x - 11, startY: shySpawn.y - 11, layer: "behind" },
        { id: "adventurous-1", kind: "adventurous", color: "#4ADE80", size: 24, startX: advSpawnTop.x - 12, startY: Math.max(12, advSpawnTop.y - 18), layer: "front" },
        { id: "ferocious-1", kind: "ferocious", color: "#F87171", size: 26, startX: Math.max(12, feroSpawn.x - 13), startY: Math.max(12, feroSpawn.y - 13), layer: "front" },
        { id: "courageous-1", kind: "courageous", color: "#60A5FA", size: 24, startX: courSpawn.x - 12, startY: courSpawn.y - 12, layer: "front" },
      ];
      setCharacters(newChars);
    } catch (e: any) {
      setError(e?.message || "Segmentation error");
    } finally {
      setLoading(false);
    }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, renderSize.w, renderSize.h]);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        <Text style={styles.title}>Cloud Playground</Text>
        <View style={styles.row}>
          <TouchableOpacity style={styles.button} onPress={takePhoto}>
            <Text style={styles.buttonText}>Take Photo</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.button} onPress={pickFromLibrary}>
            <Text style={styles.buttonText}>Pick Image</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.button, !imageBase64 ? styles.buttonDisabled : null]} onPress={segment} disabled={!imageBase64 || loading}>
            <Text style={styles.buttonText}>{loading ? "Processing..." : "Detect Clouds"}</Text>
          </TouchableOpacity>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <View
          style={[styles.preview, { width: renderSize.w, height: renderSize.h }]}
          onLayout={(e) => {
            containerWidth.current = e.nativeEvent.layout.width;
            containerHeight.current = e.nativeEvent.layout.height;
            const w = e.nativeEvent.layout.width;
            const h = Math.round(w * 1.6);
            setRenderSize({ w, h });
          }}
        >
          {imageUri ? (
            <RNImage source={{ uri: imageUri }} style={StyleSheet.absoluteFillObject as any} resizeMode="cover" />
          ) : (
            <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
              <Text style={styles.placeholderText}>Capture a portrait sky photo to begin</Text>
            </View>
          )}

          {/* 1) Characters that hide behind clouds (rendered first) */}
          {characters.filter(c => c.layer === "behind").map((c) => (
            <CharacterSprite key={c.id} c={c} bounds={renderSize} boxes={[]} />
          ))}

          {/* 2) Overlay outlines that will occlude shy characters */}
          {segments ? (
            <Svg width={renderSize.w} height={renderSize.h} viewBox={`0 0 ${renderSize.w} ${renderSize.h}`}>
              {segments.polygons.map((poly, idx) => {
                const d = poly.points
                  .map((p, i) => `${i === 0 ? "M" : "L"} ${p[0] * scale.sx} ${p[1] * scale.sy}`)
                  .join(" ") + " Z";
                return <Path key={idx} d={d} stroke="#00D1FF" strokeWidth={2} fill="rgba(0, 209, 255, 0.18)" />;
              })}
            </Svg>
          ) : null}

          {/* 3) Front layer characters */}
          {characters.filter(c => c.layer === "front").map((c) => (
            <CharacterSprite key={c.id} c={c} bounds={renderSize} boxes={[]} />
          ))}

          {loading ? (
            <View style={styles.loadingOverlay}>
              <ActivityIndicator size="large" color="#fff" />
            </View>
          ) : null}
        </View>

        <Text style={styles.help}>Shy hides behind clouds. Adventurous jumps from high clouds. Courageous stands up to ferocious ones.</Text>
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
});