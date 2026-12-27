export { initializeApp } from 'firebase/app';
export { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut, connectAuthEmulator, signInWithCredential } from 'firebase/auth';
export { getFirestore, collection, doc, onSnapshot, query, where, orderBy, limit, getDocs, setDoc, updateDoc, connectFirestoreEmulator, documentId } from 'firebase/firestore';
export { getFunctions, httpsCallable, connectFunctionsEmulator } from 'firebase/functions';
