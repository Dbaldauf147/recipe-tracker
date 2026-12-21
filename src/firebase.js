import { initializeApp } from 'firebase/app';
import { getAuth, initializeAuth, inMemoryPersistence, GoogleAuthProvider, FacebookAuthProvider, OAuthProvider } from 'firebase/auth';
import { initializeFirestore } from 'firebase/firestore';
import { pickAuthDomain } from './utils/authDomain.js';
import { IS_NEW_USER_PREVIEW } from './utils/newUserPreview.js';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: pickAuthDomain(
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    import.meta.env.VITE_FIREBASE_AUTH_SAME_ORIGIN,
    typeof window !== 'undefined' ? window.location.hostname : '',
  ),
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);

// The /new-user preview is never signed in: in-memory auth doesn't pick up the
// session this browser may already hold for the real app, and can't end it.
export const auth = IS_NEW_USER_PREVIEW
  ? initializeAuth(app, { persistence: inMemoryPersistence })
  : getAuth(app);
// `ignoreUndefinedProperties` makes Firestore drop fields whose value is
// `undefined` instead of throwing. Bulk-imported restaurants have lots of
// optional fields (mealType, dish, address, …) that are commonly undefined,
// and writing them with the default behavior errors with "Function setDoc
// called with invalid data. Unsupported field value: undefined".
export const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
export const googleProvider = new GoogleAuthProvider();
export const facebookProvider = new FacebookAuthProvider();
export const appleProvider = new OAuthProvider('apple.com');

