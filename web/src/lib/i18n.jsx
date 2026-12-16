import { createContext, useCallback, useContext, useMemo, useState } from "react";

/**
 * Ambulance copy in English, Bengali and Hindi. Maithili and Santhali are
 * offered on the picker but use the Hindi table (AGENT.md §16.1). Nothing in
 * this file is clinical advice; the 108 wording is fixed.
 */
export const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "bn", label: "বাংলা" },
  { code: "hi", label: "हिन्दी" },
  { code: "mai", label: "मैथिली" },
  { code: "sat", label: "संताली" },
];

const en = {
  "app.title": "ICU bed lock",
  "app.prototype": "Prototype",
  "app.prototypeBody": "Do not use this for a real emergency. Call 108.",
  "consent.title": "One ICU bed, while you drive",
  "consent.body":
    "This asks nearby hospitals for one ICU bed. It does not replace the 108 ambulance service.",
  "consent.privacyTitle": "Photo privacy",
  "consent.privacyBody":
    "The hospital slip photo stays in memory only while this request is active. Only hospitals that receive your request can see it. It is deleted when the request ends or after one hour.",
  "consent.privacyRule": "Photograph the hospital slip only. Never photograph the patient.",
  "consent.language": "Language",
  "consent.start": "Start",
  "camera.title": "Photograph the hospital slip",
  "camera.body": "Keep the whole slip in the frame. Avoid shadows and glare.",
  "camera.take": "Open camera",
  "camera.retake": "Retake",
  "camera.use": "Use this photo",
  "camera.skip": "No slip - choose bed type",
  "camera.attached": "Photo attached",
  "camera.ready": "The photo will be sent after you choose a bed type.",
  "bed.title": "Which bed does the patient need?",
  "bed.body": "Choose one. A hospital can still decline if it has no matching bed.",
  "bed.L3_VENT": "Ventilator ICU",
  "bed.L3_VENT.sub": "L3 - needs a ventilator",
  "bed.L2_ICU": "ICU bed",
  "bed.L2_ICU.sub": "L2 - intensive care, no ventilator",
  "bed.SISTER_QUOTA": "Sister quota",
  "bed.SISTER_QUOTA.sub": "A reserved bed at a linked hospital",
  "bed.capability": "Special capability (optional)",
  "bed.NEURO_CT": "Neuro / CT",
  "bed.CARDIAC_CATH": "Cardiac cath",
  "bed.none": "None",
  "bed.photoNote": "The slip photo will be read after the request starts.",
  "bed.submit": "Ask hospitals for this bed",
  "bed.submitting": "Asking hospitals...",
  "waiting.offered": "Asking nearby hospitals",
  "waiting.offeredBody":
    "Keep this screen open. We send your location every {sec} seconds so a hospital can hold a bed as you get close.",
  "waiting.pre": "Hospital agreed",
  "waiting.preBody": "The bed locks when you are close. Keep driving to the hospital.",
  "waiting.locked": "Bed locked",
  "waiting.eta": "ETA",
  "waiting.etaUnknown": "Waiting for GPS",
  "waiting.asked": "Hospitals asked",
  "waiting.pending": "Still deciding",
  "waiting.cancel": "Cancel request",
  "waiting.cancelConfirm": "Cancel this request? Hospitals will stop looking.",
  "waiting.offline": "Offline. Location pings are queued and will send when the network returns.",
  "waiting.anomaly": "Location jump detected. Keep the phone still.",
  "waiting.silent": "The hospital asked whether you are still coming. Keep driving.",
  "waiting.divert": "You are moving away from the hospital. Return to the route.",
  "waiting.vitals": "Slip vitals (unverified)",
  "waiting.noPass": "No pass yet. A bed is not confirmed.",
  "pass.title": "Bed held",
  "pass.expires": "Pass expires in",
  "pass.show": "Show this QR at the gate",
  "pass.navigate": "Navigate",
  "pass.call": "Call 108",
  "pass.epoch": "Lock",
  "pass.hospitalFallback": "Hospital",
  "pass.unverified": "Vitals from the slip are unverified. The hospital will check them.",
  "noBed.REJECTED_ALL.title": "No bed confirmed",
  "noBed.REJECTED_ALL.body":
    "Continue to the nearest emergency department or call 108. Do not wait here.",
  "noBed.EXPIRED.title": "Lock expired",
  "noBed.EXPIRED.body": "The lock expired. No bed is confirmed.",
  "noBed.CANCELLED.title": "Request cancelled",
  "noBed.CANCELLED.body": "This request was cancelled. No bed is confirmed.",
  "noBed.DIVERTED.title": "Hospital diverted you",
  "noBed.DIVERTED.body":
    "Continue to the nearest emergency department or call 108. Do not wait here.",
  "noBed.call": "Call 108",
  "noBed.startOver": "Start a new request",
  "destination.title": "Destination changed",
  "destination.body":
    "The first hospital is full. We are asking its sister hospital for the same bed.",
  "destination.bodyNamed":
    "{name} is full. We are asking its sister hospital for the same bed.",
  "destination.continue": "Continue",
  "arrived.title": "Arrived",
  "arrived.body": "The gate scanned your pass. The bed is now occupied.",
  "arrived.done": "Done",
  "error.invalidToken":
    "This ambulance link is not valid. Ask the control room for a new QR sticker.",
  "error.network": "No connection. The screen will retry.",
  "error.generic": "Something went wrong. Try again.",
  "error.INVALID_IMAGE": "That file is not an image. Take a photo of the slip.",
  "error.PHOTO_TOO_LARGE": "That photo is too large. Take a smaller one.",
  "error.ACTIVE_REQUEST_EXISTS": "This ambulance already has an active request.",
  "error.RATE_LIMITED": "Too many attempts. Wait a moment and try again.",
  "error.INVALID_INPUT": "Some details were not valid. Check the form.",
  "error.NO_VACANCY": "That bed was taken. Ask again.",
  "common.retry": "Try again",
  "common.back": "Back",
  "common.loading": "Loading...",
  "common.min": "min",
  "common.km": "km",
  "common.offline": "Offline",
  "common.online": "Live",
  "common.photoUnavailable": "Photo unavailable",
  "vitals.age": "Age",
  "vitals.sex": "Sex",
  "vitals.spo2": "SpO2",
  "vitals.bp": "BP",
  "vitals.pulse": "Pulse",
  "vitals.gcs": "GCS",
  "vitals.temperatureC": "Temp",
  "vitals.chiefComplaint": "Complaint",
  "vitals.M": "Male",
  "vitals.F": "Female",
  "vitals.O": "Other",
};

const bn = {
  "app.title": "আইসিইউ বেড লক",
  "app.prototype": "প্রোটোটাইপ",
  "app.prototypeBody": "প্রকৃত জরুরি অবস্থায় এটি ব্যবহার করবেন না। ১০৮ নম্বরে কল করুন।",
  "consent.title": "গাড়ি চলার সময় একটি আইসিইউ বেড",
  "consent.body":
    "এটি কাছের হাসপাতালগুলোর কাছে একটি আইসিইউ বেডের জন্য অনুরোধ পাঠায়। এটি ১০৮ অ্যাম্বুলেন্স পরিষেবার বিকল্প নয়।",
  "consent.privacyTitle": "ছবির গোপনীয়তা",
  "consent.privacyBody":
    "হাসপাতালের স্লিপের ছবি শুধু এই অনুরোধ সক্রিয় থাকাকালীন মেমরিতে থাকে। যে হাসপাতালগুলো অনুরোধ পায় শুধু তারাই এটি দেখতে পারে। অনুরোধ শেষ হলে বা এক ঘণ্টা পরে ছবিটি মুছে যায়।",
  "consent.privacyRule":
    "শুধু হাসপাতালের স্লিপের ছবি তুলুন। রোগীর ছবি কখনও তুলবেন না।",
  "consent.language": "ভাষা",
  "consent.start": "শুরু করুন",
  "camera.title": "হাসপাতালের স্লিপের ছবি তুলুন",
  "camera.body": "পুরো স্লিপ ফ্রেমে রাখুন। ছায়া ও আলোর প্রতিফলন এড়িয়ে চলুন।",
  "camera.take": "ক্যামেরা খুলুন",
  "camera.retake": "আবার তুলুন",
  "camera.use": "এই ছবি ব্যবহার করুন",
  "camera.skip": "স্লিপ নেই - বেডের ধরন বাছুন",
  "camera.attached": "ছবি সংযুক্ত হয়েছে",
  "camera.ready": "বেডের ধরন বাছার পরে ছবিটি পাঠানো হবে।",
  "bed.title": "রোগীর কোন বেড দরকার?",
  "bed.body": "একটি বাছুন। উপযুক্ত বেড না থাকলে হাসপাতাল না-ও বলতে পারে।",
  "bed.L3_VENT": "ভেন্টিলেটর আইসিইউ",
  "bed.L3_VENT.sub": "এল৩ - ভেন্টিলেটর দরকার",
  "bed.L2_ICU": "আইসিইউ বেড",
  "bed.L2_ICU.sub": "এল২ - নিবিড় পরিচর্যা, ভেন্টিলেটর ছাড়া",
  "bed.SISTER_QUOTA": "সিস্টার কোটা",
  "bed.SISTER_QUOTA.sub": "সংযুক্ত হাসপাতালে সংরক্ষিত বেড",
  "bed.capability": "বিশেষ সুবিধা (ঐচ্ছিক)",
  "bed.NEURO_CT": "নিউরো / সিটি",
  "bed.CARDIAC_CATH": "কার্ডিয়াক ক্যাথ",
  "bed.none": "কোনোটিই না",
  "bed.photoNote": "অনুরোধ শুরুর পরে স্লিপের ছবি পড়া হবে।",
  "bed.submit": "এই বেডের জন্য হাসপাতালকে জিজ্ঞাসা করুন",
  "bed.submitting": "হাসপাতালকে জিজ্ঞাসা করা হচ্ছে...",
  "waiting.offered": "কাছের হাসপাতালগুলোকে জিজ্ঞাসা করা হচ্ছে",
  "waiting.offeredBody":
    "এই স্ক্রিন খোলা রাখুন। আপনি কাছে এলে হাসপাতাল যাতে বেড ধরে রাখতে পারে, আমরা প্রতি {sec} সেকেন্ডে আপনার লোকেশন পাঠাই।",
  "waiting.pre": "হাসপাতাল রাজি হয়েছে",
  "waiting.preBody": "আপনি কাছে এলে বেড লক হবে। হাসপাতালের দিকে চালিয়ে যান।",
  "waiting.locked": "বেড লক হয়েছে",
  "waiting.eta": "পৌঁছাতে",
  "waiting.etaUnknown": "জিপিএসের অপেক্ষা",
  "waiting.asked": "হাসপাতালকে জিজ্ঞাসা",
  "waiting.pending": "এখনও সিদ্ধান্ত নিচ্ছে",
  "waiting.cancel": "অনুরোধ বাতিল",
  "waiting.cancelConfirm": "এই অনুরোধ বাতিল করবেন? হাসপাতালগুলো খোঁজা বন্ধ করবে।",
  "waiting.offline": "অফলাইন। লোকেশন পিং জমা হচ্ছে, নেটওয়ার্ক ফিরলে পাঠানো হবে।",
  "waiting.anomaly": "লোকেশনে লাফ ধরা পড়েছে। ফোনটি স্থির রাখুন।",
  "waiting.silent": "হাসপাতাল জিজ্ঞাসা করেছে আপনি আসছেন কি না। চালিয়ে যান।",
  "waiting.divert": "আপনি হাসপাতাল থেকে দূরে সরে যাচ্ছেন। রুটে ফিরুন।",
  "waiting.vitals": "স্লিপের ভাইটাল (যাচাই হয়নি)",
  "waiting.noPass": "এখনও পাস নেই। বেড নিশ্চিত হয়নি।",
  "pass.title": "বেড ধরে রাখা হয়েছে",
  "pass.expires": "পাসের সময় বাকি",
  "pass.show": "গেটে এই QR দেখান",
  "pass.navigate": "পথ দেখান",
  "pass.call": "১০৮ এ কল",
  "pass.epoch": "লক",
  "pass.hospitalFallback": "হাসপাতাল",
  "pass.unverified": "স্লিপের ভাইটাল যাচাই হয়নি। হাসপাতাল যাচাই করবে।",
  "noBed.REJECTED_ALL.title": "বেড নিশ্চিত হয়নি",
  "noBed.REJECTED_ALL.body":
    "নিকটতম জরুরি বিভাগে যান অথবা ১০৮ এ কল করুন। এখানে অপেক্ষা করবেন না।",
  "noBed.EXPIRED.title": "লকের সময় শেষ",
  "noBed.EXPIRED.body": "লকের সময় শেষ। কোনো বেড নিশ্চিত হয়নি।",
  "noBed.CANCELLED.title": "অনুরোধ বাতিল",
  "noBed.CANCELLED.body": "এই অনুরোধ বাতিল করা হয়েছে। কোনো বেড নিশ্চিত হয়নি।",
  "noBed.DIVERTED.title": "হাসপাতাল আপনাকে ডাইভার্ট করেছে",
  "noBed.DIVERTED.body":
    "নিকটতম জরুরি বিভাগে যান অথবা ১০৮ এ কল করুন। এখানে অপেক্ষা করবেন না।",
  "noBed.call": "১০৮ এ কল",
  "noBed.startOver": "নতুন অনুরোধ শুরু করুন",
  "destination.title": "গন্তব্য বদলেছে",
  "destination.body":
    "প্রথম হাসপাতাল পূর্ণ। একই বেডের জন্য তার সিস্টার হাসপাতালকে জিজ্ঞাসা করা হচ্ছে।",
  "destination.bodyNamed":
    "{name} পূর্ণ। একই বেডের জন্য তার সিস্টার হাসপাতালকে জিজ্ঞাসা করা হচ্ছে।",
  "destination.continue": "চালিয়ে যান",
  "arrived.title": "পৌঁছেছেন",
  "arrived.body": "গেট আপনার পাস স্ক্যান করেছে। বেডটি এখন দখল করা হয়েছে।",
  "arrived.done": "শেষ",
  "error.invalidToken":
    "এই অ্যাম্বুলেন্স লিংকটি বৈধ নয়। কন্ট্রোল রুম থেকে নতুন QR স্টিকার নিন।",
  "error.network": "সংযোগ নেই। স্ক্রিন আবার চেষ্টা করবে।",
  "error.generic": "কিছু ভুল হয়েছে। আবার চেষ্টা করুন।",
  "error.INVALID_IMAGE": "ফাইলটি ছবি নয়। স্লিপের ছবি তুলুন।",
  "error.PHOTO_TOO_LARGE": "ছবিটি খুব বড়। আরও ছোট ছবি তুলুন।",
  "error.ACTIVE_REQUEST_EXISTS": "এই অ্যাম্বুলেন্সের ইতিমধ্যে একটি সক্রিয় অনুরোধ আছে।",
  "error.RATE_LIMITED": "অনেকবার চেষ্টা হয়েছে। একটু পরে আবার চেষ্টা করুন।",
  "error.INVALID_INPUT": "কিছু তথ্য বৈধ নয়। ফর্মটি দেখুন।",
  "error.NO_VACANCY": "বেডটি নেওয়া হয়েছে। আবার জিজ্ঞাসা করুন।",
  "common.retry": "আবার চেষ্টা করুন",
  "common.back": "পিছনে",
  "common.min": "মিনিট",
  "common.km": "কিমি",
  "common.offline": "অফলাইন",
  "common.online": "লাইভ",
  "common.photoUnavailable": "ছবি পাওয়া যায়নি",
  "vitals.age": "বয়স",
  "vitals.sex": "লিঙ্গ",
  "vitals.spo2": "স্পিও২",
  "vitals.bp": "বিপি",
  "vitals.pulse": "পালস",
  "vitals.gcs": "জিসিএস",
  "vitals.temperatureC": "তাপমাত্রা",
  "vitals.chiefComplaint": "অভিযোগ",
  "vitals.M": "পুরুষ",
  "vitals.F": "মহিলা",
  "vitals.O": "অন্য",
};

const hi = {
  "app.title": "आईसीयू बेड लॉक",
  "app.prototype": "प्रोटोटाइप",
  "app.prototypeBody": "वास्तविक आपात स्थिति में इसका उपयोग न करें। 108 पर कॉल करें।",
  "consent.title": "गाड़ी चलाते समय एक आईसीयू बेड",
  "consent.body":
    "यह आस-पास के अस्पतालों से एक आईसीयू बेड मांगता है। यह 108 एम्बुलेंस सेवा का विकल्प नहीं है।",
  "consent.privacyTitle": "फोटो की गोपनीयता",
  "consent.privacyBody":
    "अस्पताल की स्लिप की फोटो केवल इस अनुरोध के सक्रिय रहने तक मेमोरी में रहती है। जिन अस्पतालों को अनुरोध मिलता है, केवल वे ही इसे देख सकते हैं। अनुरोध खत्म होने या एक घंटे बाद फोटो हटा दी जाती है।",
  "consent.privacyRule": "केवल अस्पताल की स्लिप की फोटो लें। मरीज की फोटो कभी न लें।",
  "consent.language": "भाषा",
  "consent.start": "शुरू करें",
  "camera.title": "अस्पताल की स्लिप की फोटो लें",
  "camera.body": "पूरी स्लिप फ्रेम में रखें। परछाई और चमक से बचें।",
  "camera.take": "कैमरा खोलें",
  "camera.retake": "फिर से लें",
  "camera.use": "यह फोटो इस्तेमाल करें",
  "camera.skip": "स्लिप नहीं है - बेड का प्रकार चुनें",
  "camera.attached": "फोटो जुड़ गई",
  "camera.ready": "बेड का प्रकार चुनने के बाद फोटो भेजी जाएगी।",
  "bed.title": "मरीज को कौन-सा बेड चाहिए?",
  "bed.body": "एक चुनें। उपयुक्त बेड न हो तो अस्पताल मना भी कर सकता है।",
  "bed.L3_VENT": "वेंटिलेटर आईसीयू",
  "bed.L3_VENT.sub": "एल3 - वेंटिलेटर चाहिए",
  "bed.L2_ICU": "आईसीयू बेड",
  "bed.L2_ICU.sub": "एल2 - गहन देखभाल, वेंटिलेटर के बिना",
  "bed.SISTER_QUOTA": "सिस्टर कोटा",
  "bed.SISTER_QUOTA.sub": "जुड़े अस्पताल में आरक्षित बेड",
  "bed.capability": "विशेष सुविधा (वैकल्पिक)",
  "bed.NEURO_CT": "न्यूरो / सीटी",
  "bed.CARDIAC_CATH": "कार्डियक कैथ",
  "bed.none": "कोई नहीं",
  "bed.photoNote": "अनुरोध शुरू होने के बाद स्लिप की फोटो पढ़ी जाएगी।",
  "bed.submit": "इस बेड के लिए अस्पतालों से पूछें",
  "bed.submitting": "अस्पतालों से पूछा जा रहा है...",
  "waiting.offered": "आस-पास के अस्पतालों से पूछा जा रहा है",
  "waiting.offeredBody":
    "यह स्क्रीन खुली रखें। जब आप करीब पहुंचें तो अस्पताल बेड रोक सके, इसलिए हम हर {sec} सेकंड में आपकी लोकेशन भेजते हैं।",
  "waiting.pre": "अस्पताल तैयार है",
  "waiting.preBody": "जब आप करीब पहुंचेंगे, बेड लॉक हो जाएगा। अस्पताल की ओर चलते रहें।",
  "waiting.locked": "बेड लॉक हुआ",
  "waiting.eta": "पहुंचने में",
  "waiting.etaUnknown": "जीपीएस की प्रतीक्षा",
  "waiting.asked": "अस्पतालों से पूछा",
  "waiting.pending": "अभी फैसला नहीं",
  "waiting.cancel": "अनुरोध रद्द करें",
  "waiting.cancelConfirm": "यह अनुरोध रद्द करें? अस्पताल खोजना बंद कर देंगे।",
  "waiting.offline": "ऑफलाइन। लोकेशन पिंग कतार में हैं, नेटवर्क लौटने पर भेजी जाएंगी।",
  "waiting.anomaly": "लोकेशन में उछाल मिला। फोन को स्थिर रखें।",
  "waiting.silent": "अस्पताल ने पूछा है कि आप आ रहे हैं या नहीं। चलते रहें।",
  "waiting.divert": "आप अस्पताल से दूर जा रहे हैं। मार्ग पर लौटें।",
  "waiting.vitals": "स्लिप के वाइटल (असत्यापित)",
  "waiting.noPass": "अभी पास नहीं। बेड तय नहीं है।",
  "pass.title": "बेड रोका गया",
  "pass.expires": "पास की समय सीमा",
  "pass.show": "गेट पर यह QR दिखाएं",
  "pass.navigate": "रास्ता दिखाएं",
  "pass.call": "108 पर कॉल करें",
  "pass.epoch": "लॉक",
  "pass.hospitalFallback": "अस्पताल",
  "pass.unverified": "स्लिप के वाइटल असत्यापित हैं। अस्पताल जांच करेगा।",
  "noBed.REJECTED_ALL.title": "बेड तय नहीं हुआ",
  "noBed.REJECTED_ALL.body":
    "नजदीकी आपातकालीन विभाग जाएं या 108 पर कॉल करें। यहां इंतजार न करें।",
  "noBed.EXPIRED.title": "लॉक की समय सीमा खत्म",
  "noBed.EXPIRED.body": "लॉक की समय सीमा खत्म। कोई बेड तय नहीं है।",
  "noBed.CANCELLED.title": "अनुरोध रद्द",
  "noBed.CANCELLED.body": "यह अनुरोध रद्द किया गया। कोई बेड तय नहीं है।",
  "noBed.DIVERTED.title": "अस्पताल ने आपको डाइवर्ट किया",
  "noBed.DIVERTED.body":
    "नजदीकी आपातकालीन विभाग जाएं या 108 पर कॉल करें। यहां इंतजार न करें।",
  "noBed.call": "108 पर कॉल करें",
  "noBed.startOver": "नया अनुरोध शुरू करें",
  "destination.title": "गंतव्य बदला",
  "destination.body":
    "पहला अस्पताल भर गया है। उसी बेड के लिए उसके सिस्टर अस्पताल से पूछा जा रहा है।",
  "destination.bodyNamed":
    "{name} भर गया है। उसी बेड के लिए उसके सिस्टर अस्पताल से पूछा जा रहा है।",
  "destination.continue": "जारी रखें",
  "arrived.title": "पहुंच गए",
  "arrived.body": "गेट ने आपका पास स्कैन किया। बेड अब भरा हुआ है।",
  "arrived.done": "पूरा",
  "error.invalidToken":
    "यह एम्बुलेंस लिंक मान्य नहीं है। कंट्रोल रूम से नया QR स्टिकर लें।",
  "error.network": "कनेक्शन नहीं है। स्क्रीन फिर कोशिश करेगी।",
  "error.generic": "कुछ गड़बड़ हुई। फिर कोशिश करें।",
  "error.INVALID_IMAGE": "यह फाइल इमेज नहीं है। स्लिप की फोटो लें।",
  "error.PHOTO_TOO_LARGE": "फोटो बहुत बड़ी है। छोटी फोटो लें।",
  "error.ACTIVE_REQUEST_EXISTS": "इस एम्बुलेंस का पहले से एक सक्रिय अनुरोध है।",
  "error.RATE_LIMITED": "बहुत बार कोशिश हुई। थोड़ी देर बाद फिर कोशिश करें।",
  "error.INVALID_INPUT": "कुछ जानकारी मान्य नहीं है। फॉर्म देखें।",
  "error.NO_VACANCY": "वह बेड ले लिया गया। फिर से पूछें।",
  "common.retry": "फिर कोशिश करें",
  "common.back": "पीछे",
  "common.loading": "लोड हो रहा है...",
  "common.min": "मिनट",
  "common.km": "किमी",
  "common.offline": "ऑफलाइन",
  "common.online": "लाइव",
  "common.photoUnavailable": "फोटो उपलब्ध नहीं",
  "vitals.age": "उम्र",
  "vitals.sex": "लिंग",
  "vitals.spo2": "स्पो2",
  "vitals.bp": "बीपी",
  "vitals.pulse": "नाड़ी",
  "vitals.gcs": "जीसीएस",
  "vitals.temperatureC": "तापमान",
  "vitals.chiefComplaint": "शिकायत",
  "vitals.M": "पुरुष",
  "vitals.F": "महिला",
  "vitals.O": "अन्य",
};

const TABLES = { en, bn, hi };
const STORAGE_KEY = "icu-lock:language";
const Context = createContext(null);

function readStoredLanguage() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(() => readStoredLanguage() ?? "en");

  const setLang = useCallback((code) => {
    const next = LANGUAGES.some((entry) => entry.code === code) ? code : "en";
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private mode: the choice lasts for this visit.
    }
  }, []);

  const value = useMemo(() => {
    const effective = TABLES[lang] ? lang : "hi";
    const t = (key, vars) => {
      const template = TABLES[effective][key] ?? en[key] ?? key;
      if (!vars) return template;
      return String(template).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
    };
    return { lang, effectiveLang: effective, setLang, t };
  }, [lang, setLang]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n() {
  const value = useContext(Context);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}
