/* Firebase settings — Remember-All uses the same Firebase project as Thriftaholics
   (its data lives in its own place: remember_users/<uid>/…).
   Copy the six values from Firebase console → Project settings → Your apps → Web app (Part 5 of the
   Cloud Sync Setup Guide). These values are not secret: your cloud sign-in, the Firestore rules and the
   app-password encryption protect the data. Leave the PASTE_ values to keep cloud sync turned off. */
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyD7wBCq_HsfxhxExPVhaSDhFRW-MEcIpBY",
  authDomain: "thriftaholics.firebaseapp.com",
  projectId: "thriftaholics",
  storageBucket: "thriftaholics.firebasestorage.app",
  messagingSenderId: "492180511533",
  appId: "1:492180511533:web:3b68a45a3d875cf5a411a4"
};
