"use client";

import ContactForm from "@/components/business-card/ContactForm";
import ImageSelector from "@/components/business-card/ImageSelector";
import LoadingSpinner from "@/components/business-card/LoadingSpinner";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
} from "@/lib/constants/error-messages";
import { db } from "@/lib/firebase";
import { Crown } from "lucide-react";
import {
  getScanQuota,
  type ScanQuota,
} from "@/services/business-card/scanQuotaService";
import {
  enhanceBusinessCardImage,
  type EnhancedImageResult,
} from "@/services/business-card/imageEnhancement";
import { downloadVCard } from "@/services/business-card/vcardService";
import { AppStatus, ContactInfo } from "@/types/business-card";
import { doc, getDoc } from "firebase/firestore";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useRef } from "react";

export default function BusinessCardScanPage() {
  const router = useRouter();
  const { user, getIdToken } = useAuth();
  const { t, language } = useLanguage();
  const [resume,setResume]=useState(false);
  const [saving,setSaving]=useState(false);
  const ticket=useRef<{key:string,uid:string}|null>(null);
  const locked=useRef(false);
  const english=language==="en";
  const explain=useCallback((code:string)=>{
    if(code==="quotaExceeded")return t("quotaExceeded");
    if(code==="requestConflict")return english?"Please select the same image.":"前の受付と同じ画像を選択してください。";
    if(code==="alreadySaved")return english?"This card has already been saved.":"この名刺はすでに保存済みです。";
    if(code==="scanExpired")return english?"No matching receipt was found.":"再送できる受付がありません。";
    if(code==="scanInProgress")return english?"Processing or pending. No new scan was started.":"読み取り中または結果確認待ちです。重複して読み取りません。";
    if(code==="rateLimited")return english?"Please wait before trying again.":"時間をおいてから再度お試しください。";
    if(code==="invalid")return ERROR_MESSAGES.OCR_UNSUPPORTED_FORMAT;
    return code;
  },[english,t]);
  const [appStatus, setAppStatus] = useState<AppStatus>(AppStatus.IDLE);
  const [contactInfo, setContactInfo] = useState<ContactInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string | null>(null);
  const [enhancedImage, setEnhancedImage] =
    useState<EnhancedImageResult | null>(null);
  const [imageQualityWarnings, setImageQualityWarnings] = useState<string[]>(
    [],
  );
  const [scanQuota, setScanQuota] = useState<ScanQuota | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);

  const refreshQuota = useCallback(async () => {
    if (user?.uid) {
      const quota = await getScanQuota(user.uid);
      setScanQuota(quota);
    }
  }, [user]);

  useEffect(() => {
    refreshQuota();
  }, [refreshQuota]);

  // ユーザープロファイルを取得
  useEffect(() => {
    const fetchUserProfile = async () => {
      if (user?.uid) {
        try {
          const userRef = doc(db, "users", user.uid);
          const userSnap = await getDoc(userRef);
          if (userSnap.exists()) {
            setUserProfile(userSnap.data());
          }
        } catch (error) {
          console.error("Error fetching user profile:", error);
        }
      }
    };
    fetchUserProfile();
  }, [user]);

  const handleImageSelected = useCallback(
    async (file: File, warnings: string[]) => {
      if(!user || locked.current)return;
      locked.current=true;
      ticket.current=null;
      setAppStatus(AppStatus.PROCESSING);
      setError(null);
      setContactInfo(null);
      setEnhancedImage(null);
      setImageQualityWarnings(warnings);

      // Log HEIC format detection for monitoring
      if (file.type === "image/heic" || file.type === "image/heif") {
        console.log("📱 HEIC format detected from mobile device");
        console.log("Proceeding with Gemini Flash Latest processing");
      }

      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = async () => {
        if (typeof reader.result !== "string") {
          locked.current=false;
          setError(ERROR_MESSAGES.IMAGE_READ_FAILED);
          setAppStatus(AppStatus.IDLE);
          return;
        }

        const base64Data = reader.result;
        const base64Image = base64Data.split(",")[1];
        setImageBase64(base64Image);
        setImageMimeType(file.type);

        try {
          let imageForOcr = base64Data;
          let mimeTypeForOcr = file.type;

          try {
            const enhanced = await enhanceBusinessCardImage(base64Data);
            setEnhancedImage(enhanced);
            imageForOcr = enhanced.dataUrl;
            mimeTypeForOcr = enhanced.mimeType;
          } catch (enhanceError) {
            console.warn("Image enhancement skipped:", enhanceError);
          }

          // Get ID token for authentication
          const idToken = await getIdToken();
          if (!idToken) {
            throw new Error(ERROR_MESSAGES.AUTH_LOGIN_REQUIRED);
          }

          let key=crypto.randomUUID() as string;
          if(resume){
            const latest=await fetch("/api/business-card/scan",{method:"POST",cache:"no-store",
              headers:{Authorization:"Bearer "+idToken,"X-Scan-Intent":"latest","Content-Type":"application/json"},body:"{}"});
            key=latest.ok?(await latest.json()).key:"";
            if(!key)throw Error(explain("scanExpired"));
          }
          ticket.current={key,uid:user.uid};
          // Requests are never automatically resubmitted after a transport error.
          const response = await fetch("/api/business-card/scan", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key":key,
              ...(resume?{"X-Scan-Intent":"retry"}:{}),
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              image: imageForOcr,
              mimeType: mimeTypeForOcr,
            }),
          });

          // Check if response is ok before parsing JSON
          if (!response.ok) {
            // Try to get error details from response
            let errorMessage = `Server error: ${response.status}`;
            try {
              const errorText = await response.text();
              console.error("Server error response:", errorText);

              // Check if it's an HTML error page
              if (
                errorText.includes("Request Entity Too Large") ||
                errorText.includes("Request En")
              ) {
                errorMessage =
                  "画像サイズが大きすぎます。4MB以下の画像をご利用ください。";
              } else if (
                errorText.includes("<!DOCTYPE") ||
                errorText.includes("<html")
              ) {
                errorMessage =
                  "サーバーエラーが発生しました。しばらく時間をおいてから再試行してください。";
              } else {
                // Try to parse as JSON for structured error
                try {
                  const errorJson = JSON.parse(errorText);
                  errorMessage =
                    errorJson.error || errorJson.details || errorMessage;
                } catch {
                  // Keep the default error message
                }
              }
            } catch (textError) {
              console.error("Failed to read error response:", textError);
            }

            throw new Error(explain(errorMessage));
          }

          // Parse JSON response only if response is ok
          const result = await response.json();

          if (result.success) {
            setContactInfo(result.data);
            setAppStatus(AppStatus.EDITING);

            // 処理時間をログに記録
            if (result.processingTime) {
              console.log(`OCR completed in ${result.processingTime}ms`);
              const seconds = (result.processingTime / 1000).toFixed(1);
              toast({
                title: t("success"),
                description: SUCCESS_MESSAGES.OCR_SUCCESS_WITH_TIME(seconds),
              });
            } else {
              toast({
                title: t("success"),
                description: SUCCESS_MESSAGES.OCR_SUCCESS,
              });
            }
          } else {
            // Translate error message if it's a translation key
            const errorMessage =
              t(result.error) ||
              result.error ||
              "Failed to extract information";
            throw new Error(explain(errorMessage));
          }
        } catch (e) {
          console.error("OCR Processing Error:", e);
          const errorMessage =
            e instanceof Error
              ? e.message
              : ERROR_MESSAGES.OCR_EXTRACTION_FAILED;
          setError(errorMessage);
          setAppStatus(AppStatus.IDLE);
          toast({
            title: t("error"),
            description: errorMessage,
            variant: "destructive",
          });
        } finally { locked.current=false; }
      };
      reader.onerror = () => {
        locked.current=false;
        setError(ERROR_MESSAGES.IMAGE_READ_FAILED);
        setAppStatus(AppStatus.IDLE);
      };
    },
    [getIdToken, t, user, resume, explain],
  );

  const handleSaveContact = async (
    updatedContactInfo: ContactInfo,
    selectedImageBase64?: string | null,
    selectedImageMimeType?: string | null,
  ) => {
    if(locked.current)return;
    locked.current=true;
    setSaving(true);
    setError(null);
    try {
      const current=ticket.current;
      if(!current||!user||user.uid!==current.uid)throw Error(ERROR_MESSAGES.AUTH_LOGIN_REQUIRED);
      const token=await getIdToken();
      if(!token)throw Error(ERROR_MESSAGES.AUTH_LOGIN_REQUIRED);
      const res=await fetch("/api/business-card/saved",{
        method:"POST",cache:"no-store",
        headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({...updatedContactInfo,key:current.key})});
      const result=await res.json();
      if(!res.ok||!result.success||!result.docId){
        setError(result.error==="quotaExceeded"?t("quotaExceeded"):t("saveFailed"));
        return;
      }
      downloadVCard(updatedContactInfo,selectedImageBase64??imageBase64,selectedImageMimeType??imageMimeType);
      toast({title:t("success"),description:SUCCESS_MESSAGES.VCARD_DOWNLOAD_SUCCESS});
      handleReset();
      await refreshQuota();
    }catch{
      setError(t("saveFailed"));
    }finally{
      locked.current=false;
      setSaving(false);
    }
  };

  const handleReset = () => {
    ticket.current=null;
    setResume(false);
    setAppStatus(AppStatus.IDLE);
    setContactInfo(null);
    setError(null);
    setImageBase64(null);
    setImageMimeType(null);
    setEnhancedImage(null);
    setImageQualityWarnings([]);
  };

  const renderContent = () => {
    switch (appStatus) {
      case AppStatus.PROCESSING:
        return <LoadingSpinner />;
      case AppStatus.EDITING:
        if (contactInfo) {
          return (
            <>
            {error && <p role="alert" className="mx-auto text-red-700 text-sm text-center p-3">{error}</p>}
            {saving && <p role="status" className="text-center">{t("processing")}</p>}
            <ContactForm
              initialData={contactInfo}
              onSave={handleSaveContact}
              onCancel={()=>{if(!locked.current)handleReset()}}
              imageBase64={imageBase64}
              imageMimeType={imageMimeType}
              enhancedImageBase64={enhancedImage?.base64 || null}
              enhancedImageMimeType={enhancedImage?.mimeType || null}
              imageQualityWarnings={imageQualityWarnings}
            />
            </>
          );
        }
      // Fallthrough to idle if contactInfo is somehow null
      case AppStatus.IDLE:
      default:
        return (
          <>
            <ImageSelector onImageSelected={handleImageSelected} error={error} />
            <label className="mt-4 flex items-center justify-center gap-2 text-sm text-gray-600">
              <input type="checkbox" checked={resume} onChange={e=>setResume(e.target.checked)} />
              {english?"Check the last scan using the same image":"同じ画像で前の読み取り結果を確認する"}
            </label>
          </>
        );
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <div className="w-full px-4 py-4 bg-white border-b">
        <div className="flex justify-between items-center">
          <button
            onClick={() => router.push("/dashboard")}
            className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900 touch-manipulation"
          >
            <svg
              className="w-5 h-5 mr-2"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
            {t("backToDashboard")}
          </button>

          {userProfile?.username && (
            <button
              onClick={() => router.push(`/p/${userProfile.username}`)}
              className="inline-flex items-center text-sm text-blue-600 hover:text-blue-800 touch-manipulation"
            >
              <svg
                className="w-5 h-5 mr-2"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                />
              </svg>
              {t("viewPublicProfile")}
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center px-4 py-8">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">
              {t("businessCardScanner")}
            </h1>
            <p className="text-sm sm:text-base text-gray-600 mt-2">
              {t("scanBusinessCardDescription")}
            </p>

            {/* スキャン上限表示 */}
            {scanQuota && (
              <div
                className={`mt-4 p-4 rounded-lg border ${
                  scanQuota.plan === "pro"
                    ? "bg-gradient-to-r from-yellow-50 to-amber-50 border-yellow-300"
                    : "bg-blue-50 border-blue-200"
                }`}
              >
                {/* Plan Badge */}
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    {scanQuota.plan === "pro" && (
                      <Crown className="w-4 h-4 text-yellow-600" />
                    )}
                    <span
                      className={`text-xs font-semibold ${
                        scanQuota.plan === "pro"
                          ? "text-yellow-700"
                          : "text-blue-700"
                      }`}
                    >
                      {scanQuota.plan === "pro" ? t("proPlan") : t("freePlan")}
                    </span>
                  </div>
                  <span className="text-xs text-gray-500">
                    {t("reset")}: {scanQuota.daysRemaining} {t("daysRemaining")}
                  </span>
                </div>

                {/* Scan Count */}
                <div className="flex items-center justify-between">
                  <span
                    className={`text-sm ${
                      scanQuota.plan === "pro"
                        ? "text-yellow-800"
                        : "text-blue-800"
                    }`}
                  >
                    {t("scansThisMonth")}
                  </span>
                  <span
                    className={`text-lg font-bold ${
                      scanQuota.plan === "pro"
                        ? "text-yellow-900"
                        : "text-blue-900"
                    }`}
                  >
                    {scanQuota.used}
                    {scanQuota.plan === "pro" ? (
                      <span className="text-sm font-normal ml-1">
                        ({t("unlimited")})
                      </span>
                    ) : (
                      <span className="text-sm font-normal ml-1">
                        / {scanQuota.limit}
                      </span>
                    )}
                  </span>
                </div>

                {/* Warning for free users approaching limit */}
                {scanQuota.plan === "free" &&
                  scanQuota.used >= scanQuota.limit - 3 &&
                  scanQuota.used < scanQuota.limit && (
                    <p className="text-xs text-orange-600 mt-2">
                      ⚠️ {t("approachingMonthlyLimit")}
                    </p>
                  )}

                {/* Limit reached message */}
                {scanQuota.plan === "free" &&
                  scanQuota.used >= scanQuota.limit && (
                    <div className="mt-3 p-2 bg-orange-100 border border-orange-300 rounded">
                      <p className="text-xs text-orange-800 font-medium">
                        {t("scanLimitReached")}
                      </p>
                      <p className="text-xs text-orange-700 mt-1">
                        {t("upgradeForUnlimited")}
                      </p>
                    </div>
                  )}
              </div>
            )}
          </div>
          {renderContent()}
        </div>
      </div>
    </div>
  );
}
