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

export default function Index() {
  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [segments, setSegments] = useState<SegmentResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const animX = useSharedValue(30);
  const animY = useSharedValue(30);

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

  useEffect(() => {
    return () => {
      cancelAnimation(animX);
      cancelAnimation(animY);
    };
  }, []);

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
      // If landscape, rotate 90 degrees to portrait
      if (w > h && asset.uri) {
        const result = await manipulateAsync(
          asset.uri,
          [{ rotate: 90 }],
          { compress: 0.8, format: SaveFormat.JPEG, base64: true }
        );
        return { uri: result.uri, base64: result.base64 ?? null, width: result.width, height: result.height };
      }
      // Otherwise, also normalize/compress and include base64 to ensure consistent orientation
      if (asset.uri) {
        const result = await manipulateAsync(
          asset.uri,
          [],
          { compress: 0.8, format: SaveFormat.JPEG, base64: true }
        );
        return { uri: result.uri, base64: result.base64 ?? null, width: result.width, height: result.height };
      }
    } catch (e) {
      // fallback to original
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
      // Character animation within portrait bounds
      const maxX = Math.max(12, renderSize.w - 24);
      const maxY = Math.max(12, renderSize.h - 24);
      animX.value = withRepeat(withTiming(maxX, { duration: 2200, easing: Easing.inOut(Easing.quad) }), -1, true);
      animY.value = withRepeat(withTiming(maxY, { duration: 1600, easing: Easing.inOut(Easing.quad) }), -1, true);
    } catch (e: any) {
      setError(e?.message || "Segmentation error");
    } finally {
      setLoading(false);
    }
  }, [imageBase64, EXPO_PUBLIC_BACKEND_URL, renderSize.w, renderSize.h]);

  const characterStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: animX.value },
      { translateY: animY.value },
    ],
  }));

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
            // Keep portrait aspect ~ 10:16 based on new width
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

          {segments ? (
            <Svg width={renderSize.w} height={renderSize.h} viewBox={`0 0 ${renderSize.w} ${renderSize.h}`}>
              {/* Outlines */}
              {segments.polygons.map((poly, idx) => {
                const d = poly.points
                  .map((p, i) => `${i === 0 ? "M" : "L"} ${p[0] * scale.sx} ${p[1] * scale.sy}`)
                  .join(" ") + " Z";
                return <Path key={idx} d={d} stroke="#00D1FF" strokeWidth={2} fill="rgba(0, 209, 255, 0.12)" />;
              })}
            </Svg>
          ) : null}

          {/* Playful character */}
          {segments ? (
            <Animated.View style={[styles.character, characterStyle]}>
              <Svg width={24} height={24}>
                <G>
                  <Circle cx={12} cy={12} r={10} fill="#FF7AC3" />
                  <Circle cx={9} cy={10} r={2} fill="#fff" />
                  <Circle cx={15} cy={10} r={2} fill="#fff" />
                </G>
              </Svg>
            </Animated.View>
          ) : null}

          {loading ? (
            <View style={styles.loadingOverlay}>
              <ActivityIndicator size="large" color="#fff" />
            </View>
          ) : null}
        </View>

        <Text style={styles.help}>Tip: Portrait photos give the best playground feel. Characters will bounce around detected clouds.</Text>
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
  character: { position: "absolute", width: 24, height: 24 },
});