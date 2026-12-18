// Zipp — notifications quand l'app est fermée (Web Push) : le pont entre l'app et le navigateur.
// L'app appelle window.zippPush.* ; chaque fonction renvoie toujours un texte (jamais d'erreur).
(function () {
  'use strict';

  function versOctets(b64u) {
    var s = b64u.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function versB64u(tampon) {
    if (!tampon) return '';
    var o = new Uint8Array(tampon), s = '';
    for (var i = 0; i < o.length; i++) s += String.fromCharCode(o[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function iphone() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function ecranAccueil() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  function possible() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function enregistrer() {
    return navigator.serviceWorker.register('zipp_push_sw.js');
  }

  function texte(abo) {
    return JSON.stringify({
      endpoint: abo.endpoint,
      p256dh: versB64u(abo.getKey('p256dh')),
      auth: versB64u(abo.getKey('auth'))
    });
  }

  async function abonnementActuel() {
    var r = await navigator.serviceWorker.getRegistration();
    return r ? await r.pushManager.getSubscription() : null;
  }

  window.zippPush = {
    // non_supporte · ecran_accueil (iPhone : ajouter à l'écran d'accueil d'abord) · refuse · inactif · actif
    etat: async function () {
      try {
        if (!possible()) return iphone() && !ecranAccueil() ? 'ecran_accueil' : 'non_supporte';
        if (Notification.permission === 'denied') return 'refuse';
        if (Notification.permission !== 'granted') return 'inactif';
        return (await abonnementActuel()) ? 'actif' : 'inactif';
      } catch (e) {
        return 'non_supporte';
      }
    },

    // À appeler sur un toucher : permission, abonnement. Renvoie l'abonnement (JSON) ou « erreur:… ».
    abonner: async function (cle) {
      try {
        if (!possible()) return 'erreur:' + (iphone() && !ecranAccueil() ? 'ecran_accueil' : 'non_supporte');
        var permission = await Notification.requestPermission();
        if (permission !== 'granted') return 'erreur:refuse';
        var r = await enregistrer();
        await navigator.serviceWorker.ready;
        var abo = await r.pushManager.getSubscription();
        if (abo && abo.options && abo.options.applicationServerKey &&
            versB64u(abo.options.applicationServerKey) !== cle) {
          await abo.unsubscribe();
          abo = null;
        }
        if (!abo) {
          abo = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: versOctets(cle) });
        }
        return texte(abo);
      } catch (e) {
        return 'erreur:' + (e && e.message ? e.message : e);
      }
    },

    // L'abonnement déjà donné, sans rien demander (vide s'il n'y en a pas).
    actuel: async function () {
      try {
        if (!possible() || Notification.permission !== 'granted') return '';
        var abo = await abonnementActuel();
        return abo ? texte(abo) : '';
      } catch (e) {
        return '';
      }
    },

    // Une notification d'essai, tout de suite.
    essayer: async function (titre, corps) {
      try {
        var r = await navigator.serviceWorker.getRegistration();
        if (!r) return 'erreur:inactif';
        await r.showNotification(titre, { body: corps, icon: 'icons/Icon-192.png', tag: 'zipp-essai' });
        return 'ok';
      } catch (e) {
        return 'erreur:' + (e && e.message ? e.message : e);
      }
    }
  };

  // Garder le service worker à jour à chaque ouverture (sans rien demander).
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { enregistrer().catch(function () {}); });
  }
})();
