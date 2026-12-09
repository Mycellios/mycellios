import {
  PRODUCT_REVIEW_SHARE_URL, productReviewFeedbackUrl, productReviewStoreUrl,
} from "@mycellios/contracts";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppMark } from "../../components/app-mark";
import { NativeActionButton } from "../../components/native-action-button";
import { NativeSymbol } from "../../components/native-symbol";
import { useI18n } from "../../lib/i18n";
import { native, useMobileTokens, useThemedStyles } from "../../lib/native";
import { useSideInsets } from "../../lib/side-insets";

const scores = [1, 2, 3, 4, 5] as const;
const storeUrl = productReviewStoreUrl(Platform.OS, {
  playPackage: process.env.EXPO_PUBLIC_MYCELLIOS_PLAY_PACKAGE,
  appStoreId: process.env.EXPO_PUBLIC_MYCELLIOS_APP_STORE_ID,
});

export default function ProductReview() {
  const { t } = useI18n();
  const router = useRouter();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const [rating, setRating] = useState<number | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const feedback = productReviewFeedbackUrl(rating === null ? "" : t("My rating: {rating}/5.", { rating }));

  function open(url: string, error: string) {
    setLinkError(null);
    void Linking.openURL(url).catch(() => setLinkError(error));
  }

  return (
    <ScrollView style={[styles.screen, sideInsets]} contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic">
      <View style={styles.intro}>
        <AppMark />
        <Text style={styles.description}>{t("Tell us how Mycellios is working for you.")}</Text>
      </View>
      <View style={styles.ratingGroup} accessibilityRole="radiogroup" accessibilityLabel={t("Private rating (optional)")}>
        <Text style={styles.label}>{t("Private rating (optional)")}</Text>
        <View style={styles.stars}>
          {scores.map(score => {
            const filled = rating !== null && rating >= score;
            return (
              <Pressable key={score} style={styles.star} accessibilityRole="radio"
                accessibilityLabel={`${score}/5`} accessibilityState={{ checked: rating === score }}
                onPress={() => setRating(score)}>
                <NativeSymbol ios={filled ? "star.fill" : "star"} android={filled ? "star" : "star-outline"}
                  color={filled ? tokens.primary : tokens.mutedForeground} size={26} />
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={styles.actions}>
        {storeUrl ? <NativeActionButton fill label={Platform.OS === "android" ? t("Rate on Google Play") : t("Rate on the App Store")}
          onPress={() => open(storeUrl, t("Could not open the store."))} /> : null}
        <NativeActionButton fill prominence={storeUrl ? "secondary" : "primary"} label={t("Send feedback by email")}
          onPress={() => open(feedback, t("Could not open your email app. Email hello@mycellios.com."))} />
        <NativeActionButton fill prominence="secondary" label={t("Share on X")}
          onPress={() => open(PRODUCT_REVIEW_SHARE_URL, t("Could not open X."))} />
        <NativeActionButton prominence="quiet" label={t("Not now")} onPress={() => { if (router.canGoBack()) router.back(); else router.replace("/(settings)/account"); }} />
        {linkError ? <Text accessibilityRole="alert" style={styles.error}>{linkError}</Text> : null}
      </View>
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { padding: 24, gap: 24 },
    intro: { alignItems: "center", gap: 16 },
    description: { color: native.secondaryLabel, fontSize: 16, textAlign: "center" },
    ratingGroup: { alignItems: "center", gap: 8 },
    label: { color: native.label, fontSize: 15, fontWeight: "600", textAlign: "center" },
    stars: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
    star: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
    actions: { gap: 8 },
    error: { color: native.label, textAlign: "center", fontSize: 14 },
  });
}

