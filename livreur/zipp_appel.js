// Zipp — appels dans l'app (Agora) : le pont entre l'app et le navigateur.
// Le kit Agora n'est chargé qu'au premier appel. Chaque fonction renvoie un texte (jamais d'erreur).
// Appels à plusieurs : chaque personne a son numéro de ligne (uid). Les images vont dans les cases
// posées par l'app : « moi » (ma caméra ou mon écran partagé) et « u<numéro> » pour les autres.
(function () {
  'use strict';

  var KIT = 'https://download.agora.io/sdk/release/AgoraRTC_N-4.24.8.js';
  var client = null, micro = null, camera = null, ecran = null;
  var distants = {};        // numéro de ligne → { audio, video }
  var presents = {};        // numéros de ligne des autres personnes dans l'appel
  var sonBloque = false, chargement = null, avant = true, volume = 100;
  var cases = {};           // nom de case → élément posé par l'app
  var placees = {};         // nom de case → piste qui y joue
  var fin = null, finEcoutee = false; // pour quitter l'appel si l'onglet se ferme

  function charger() {
    if (window.AgoraRTC) return Promise.resolve();
    if (chargement) return chargement;
    chargement = new Promise(function (ok, ko) {
      var s = document.createElement('script');
      s.src = KIT;
      s.async = true;
      s.onload = function () { ok(); };
      s.onerror = function () { chargement = null; ko(new Error('kit')); };
      document.head.appendChild(s);
    });
    return chargement;
  }

  // Ma piste vidéo : l'écran partagé s'il y en a un, sinon la caméra.
  function maVideo() { return ecran || camera; }

  // Met chaque image dans sa case ; recommence si la case a changé ou si l'image s'est arrêtée
  // (Flutter peut recréer ses cases à tout moment).
  function placer() {
    Object.keys(cases).forEach(function (nom) {
      try {
        var el = cases[nom];
        if (!el || !el.isConnected) return;
        var piste = nom === 'moi' ? maVideo() : (distants[nom.slice(1)] || {}).video;
        if (!piste) { placees[nom] = null; return; }
        var joue = placees[nom] === piste && piste.isPlaying && el.querySelector('video');
        if (joue) return;
        piste.play(el, { fit: nom === 'moi' && ecran ? 'contain' : 'cover', mirror: nom === 'moi' && !ecran && avant });
        placees[nom] = piste;
      } catch (e) { /* rien */ }
    });
  }

  // La vidéo à mettre en petite fenêtre : la première personne qui a sa caméra, sinon la mienne.
  function videoPrincipale() {
    var noms = Object.keys(cases).filter(function (n) { return n !== 'moi'; });
    for (var i = 0; i < noms.length; i++) {
      var el = cases[noms[i]];
      var piste = (distants[noms[i].slice(1)] || {}).video;
      if (piste && el && el.isConnected) {
        var v = el.querySelector('video');
        if (v) return v;
      }
    }
    var m = cases.moi;
    if (maVideo() && m && m.isConnected) return m.querySelector('video');
    return null;
  }

  function ouvrirPetitEcran() {
    var v = videoPrincipale();
    if (!v) return Promise.resolve('erreur:pas_de_video');
    if (!document.pictureInPictureEnabled || !v.requestPictureInPicture) return Promise.resolve('erreur:non_supporte');
    try { v.disablePictureInPicture = false; } catch (e) { /* rien */ }
    return v.requestPictureInPicture().then(function () { return 'ok'; }, function (e) {
      return 'erreur:' + ((e && e.name) || 'refuse');
    });
  }

  function fermerPetitEcran() {
    try {
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(function () {});
    } catch (e) { /* rien */ }
  }

  function nettoyer() {
    micro = null; camera = null; ecran = null;
    distants = {}; presents = {}; placees = {};
    sonBloque = false; volume = 100;
  }

  async function publierCamera() {
    var A = window.AgoraRTC;
    if (!camera) {
      avant = true;
      camera = await A.createCameraVideoTrack({ encoderConfig: '480p_1', facingMode: 'user' });
    } else {
      await camera.setEnabled(true);
    }
    if (client && !ecran && client.localTracks.indexOf(camera) < 0) await client.publish(camera);
  }

  window.zippAppel = {
    rejoindre: async function (appId, canal, jeton, uid, video) {
      try {
        await charger();
        var A = window.AgoraRTC;
        if (A.setLogLevel) A.setLogLevel(3);
        A.onAutoplayFailed = function () { sonBloque = true; };
        nettoyer();
        client = A.createClient({ mode: 'rtc', codec: 'vp8' });
        client.on('user-joined', function (u) { presents[u.uid] = true; });
        client.on('user-left', function (u) {
          delete presents[u.uid];
          delete distants[u.uid];
          placees['u' + u.uid] = null;
        });
        client.on('user-published', async function (u, type) {
          try {
            await client.subscribe(u, type);
          } catch (e) { return; }
          presents[u.uid] = true;
          var d = distants[u.uid] || (distants[u.uid] = {});
          if (type === 'audio' && u.audioTrack) {
            d.audio = u.audioTrack;
            d.audio.setVolume(volume);
            d.audio.play();
          }
          if (type === 'video' && u.videoTrack) {
            d.video = u.videoTrack;
            placees['u' + u.uid] = null;
            placer();
          }
        });
        client.on('user-unpublished', function (u, type) {
          var d = distants[u.uid];
          if (d && type === 'video') { d.video = null; placees['u' + u.uid] = null; }
          if (d && type === 'audio') d.audio = null;
        });
        await client.join(appId, canal, jeton, uid);
        micro = await A.createMicrophoneAudioTrack({ AEC: true, ANS: true, AGC: true });
        await client.publish([micro]);
        var sansCamera = false;
        if (video) {
          try {
            await publierCamera();
          } catch (e) {
            camera = null; // pas de caméra (ou refusée) : l'appel continue en voix
            sansCamera = true;
          }
        }
        placer();
        return sansCamera ? 'ok:sans_camera' : 'ok';
      } catch (e) {
        var m = (e && (e.code || e.name || e.message)) || String(e);
        if (/PERMISSION|NotAllowed|denied/i.test(String(m))) return 'erreur:micro';
        if (String(m) === 'kit') return 'erreur:reseau';
        return 'erreur:' + m;
      }
    },

    quitter: async function () {
      window.zippAppel.petitEcranAuto(false);
      fermerPetitEcran();
      try {
        [micro, camera, ecran].forEach(function (p) { if (p) { p.stop(); p.close(); } });
        if (client) await client.leave();
      } catch (e) { /* rien */ }
      client = null;
      nettoyer();
      return 'ok';
    },

    muet: async function (oui) {
      try {
        if (micro) await micro.setMuted(!!oui);
        return 'ok';
      } catch (e) {
        return 'erreur';
      }
    },

    // Allumer ou couper sa caméra, à tout moment (même dans un appel commencé sans vidéo).
    camera: async function (oui) {
      try {
        if (oui) {
          await publierCamera();
        } else if (camera) {
          if (client && client.localTracks.indexOf(camera) >= 0) await client.unpublish(camera);
          camera.stop();
          camera.close();
          camera = null;
        }
        placees.moi = null;
        placer();
        return 'ok';
      } catch (e) {
        var m = (e && (e.code || e.name || e.message)) || String(e);
        return /PERMISSION|NotAllowed|denied/i.test(String(m)) ? 'erreur:refuse' : 'erreur';
      }
    },

    // Caméra de devant ou de derrière (téléphone).
    retourner: async function () {
      try {
        if (!camera || !window.AgoraRTC) return 'erreur';
        var cams = await window.AgoraRTC.getCameras();
        if (!cams || cams.length < 2) return 'une_seule';
        var actuelle = camera.getTrackLabel ? camera.getTrackLabel() : '';
        var i = cams.findIndex(function (c) { return c.label === actuelle; });
        var suivante = cams[(i + 1) % cams.length];
        await camera.setDevice(suivante.deviceId);
        avant = !avant;
        placees.moi = null;
        placer();
        return 'ok';
      } catch (e) {
        return 'erreur';
      }
    },

    // Partager son écran (ordinateur) : il remplace la caméra pour les autres, le temps du partage.
    ecranPossible: function () {
      var ok = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)
        && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
      return ok ? 'oui' : 'non';
    },

    // Pas d'« async » ici : le navigateur n'autorise le partage d'écran que tout de suite après
    // le toucher du bouton. On le demande donc en premier, puis on le donne à Agora.
    ecran: function (oui) {
      if (oui) {
        if (ecran) return Promise.resolve('ok');
        if (!client || !window.AgoraRTC) return Promise.resolve('erreur:pas_en_ligne');
        if (!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) {
          return Promise.resolve('erreur:non_supporte');
        }
        var demande;
        try {
          demande = navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
        } catch (e) {
          return Promise.resolve('erreur:non_supporte');
        }
        return demande.then(async function (flux) {
          var brute = flux.getVideoTracks()[0];
          if (!brute) return 'erreur:refuse';
          var piste = window.AgoraRTC.createCustomVideoTrack({ mediaStreamTrack: brute });
          try {
            if (camera && client.localTracks.indexOf(camera) >= 0) await client.unpublish(camera);
            ecran = piste;
            await client.publish(ecran);
          } catch (e) {
            ecran = null;
            try { piste.close(); } catch (x) { /* rien */ }
            try { brute.stop(); } catch (x) { /* rien */ }
            if (camera) { try { await client.publish(camera); } catch (x) { /* rien */ } }
            return 'erreur:' + ((e && (e.code || e.name || e.message)) || 'publication');
          }
          // « Arrêter le partage » du navigateur : on revient à la caméra.
          brute.addEventListener('ended', function () { window.zippAppel.ecran(false); });
          placees.moi = null;
          placer();
          return 'ok';
        }).catch(function (e) {
          var m = (e && (e.name || e.message)) || String(e);
          if (/NotAllowed|Permission|denied|AbortError|cancel/i.test(String(m))) return 'erreur:refuse';
          if (/NotSupported|NotFound/i.test(String(m))) return 'erreur:non_supporte';
          return 'erreur:' + m;
        });
      }
      return (async function () {
        try {
          if (ecran) {
            var e = ecran;
            ecran = null;
            if (client && client.localTracks.indexOf(e) >= 0) await client.unpublish(e);
            e.stop();
            e.close();
            if (client && camera) await client.publish(camera);
          }
          placees.moi = null;
          placer();
          return 'ok';
        } catch (e) {
          return 'erreur';
        }
      })();
    },

    partage: function () { return ecran ? 'oui' : 'non'; },

    // Si on ferme l'onglet pendant l'appel, on le quitte quand même (les autres le voient).
    garderFin: function (url, cle, jeton, appel) {
      fin = appel ? { url: url, cle: cle, jeton: jeton, appel: appel } : null;
      if (!finEcoutee) {
        finEcoutee = true;
        window.addEventListener('pagehide', function () {
          if (!fin) return;
          try {
            fetch(fin.url + '/rest/v1/rpc/terminer_appel', {
              method: 'POST',
              keepalive: true,
              headers: { apikey: fin.cle, Authorization: 'Bearer ' + fin.jeton, 'Content-Type': 'application/json' },
              body: JSON.stringify({ p_appel: fin.appel })
            });
          } catch (e) { /* rien */ }
        });
      }
      return 'ok';
    },

    // L'app l'appelle régulièrement : les images vont dans leurs cases dès qu'elles sont posées.
    placer: function () { placer(); return 'ok'; },

    // Petite fenêtre vidéo au-dessus des autres fenêtres (Chrome, Edge, Safari) : au toucher
    // d'un bouton (pas de « async » avant la demande, sinon le navigateur refuse).
    petitEcranPossible: function () { return document.pictureInPictureEnabled ? 'oui' : 'non'; },
    petitEcran: function () {
      try {
        if (document.pictureInPictureElement) {
          return document.exitPictureInPicture().then(function () { return 'ferme'; }, function () { return 'ferme'; });
        }
        return ouvrirPetitEcran();
      } catch (e) { return Promise.resolve('erreur:non_supporte'); }
    },
    // Pendant un appel vidéo : en changeant d'onglet ou de fenêtre, Chrome ouvre tout seul la
    // petite fenêtre (Chrome 134 et plus, sur ordinateur).
    petitEcranAuto: function (oui) {
      try {
        var v = videoPrincipale();
        if (v) { if (oui) v.setAttribute('autopictureinpicture', ''); else v.removeAttribute('autopictureinpicture'); }
        if (!('mediaSession' in navigator)) return 'non';
        navigator.mediaSession.setActionHandler('enterpictureinpicture', oui ? function () {
          if (!document.pictureInPictureElement) ouvrirPetitEcran();
        } : null);
        return 'ok';
      } catch (e) { return 'non'; }
    },

    // L'app donne ses cases vidéo (« moi », « u3 »…) dès qu'elle les crée.
    poser: function (nom, el) {
      cases[nom] = el;
      placees[nom] = null;
      placer();
      return 'ok';
    },

    // hors_ligne · seul · avec_autre · son_bloque (iPhone : toucher l'écran pour entendre)
    etat: function () {
      if (!client) return 'hors_ligne';
      if (sonBloque) return 'son_bloque';
      return Object.keys(presents).length ? 'avec_autre' : 'seul';
    },

    // Les numéros de ligne des personnes qui ont leur caméra (ou leur écran) allumée : « 2,3 ».
    videos: function () {
      return Object.keys(distants).filter(function (u) { return distants[u] && distants[u].video; }).join(',');
    },

    // Quelqu'un a-t-il sa caméra allumée ?
    videoAutre: function () { return window.zippAppel.videos() ? 'oui' : 'non'; },

    // Haut-parleur : le son des autres plus fort (sur ordinateur, vers les enceintes si on peut).
    // Sur un téléphone, le navigateur choisit lui-même la sortie : l'appli Android le fait vraiment.
    hautParleur: async function (oui) {
      try {
        volume = oui ? 200 : 100;
        var pistes = Object.keys(distants).map(function (u) { return distants[u].audio; }).filter(Boolean);
        pistes.forEach(function (p) { if (p.setVolume) p.setVolume(volume); });
        if (window.AgoraRTC && window.AgoraRTC.getPlaybackDevices) {
          var sorties = await window.AgoraRTC.getPlaybackDevices();
          var voulue = sorties.find(function (d) {
            return oui ? /speaker|haut-parleur|enceinte/i.test(d.label) : d.deviceId === 'default';
          });
          if (voulue) {
            for (var i = 0; i < pistes.length; i++) {
              if (pistes[i].setPlaybackDevice) await pistes[i].setPlaybackDevice(voulue.deviceId);
            }
          }
        }
        return 'ok';
      } catch (e) {
        return 'erreur';
      }
    },

    // L'appel s'affiche dans l'app : la notification « Appel de… » se tait et disparaît.
    vu: function (id) {
      try {
        if (!('serviceWorker' in navigator)) return 'ok';
        // Onglet caché : la notification qui sonne reste, jusqu'à ce qu'on revienne sur l'app.
        if (document.visibilityState !== 'visible') {
          var revenir = function () {
            if (document.visibilityState !== 'visible') return;
            document.removeEventListener('visibilitychange', revenir);
            window.zippAppel.vu(id);
          };
          document.addEventListener('visibilitychange', revenir);
          return 'ok';
        }
        navigator.serviceWorker.getRegistrations().then(function (regs) {
          regs.forEach(function (r) {
            try { if (r.active) r.active.postMessage({ type: 'appel-vu', id: id }); } catch (e) { /* rien */ }
            try {
              r.getNotifications({ tag: 'appel-' + id }).then(function (ns) { ns.forEach(function (n) { n.close(); }); });
            } catch (e) { /* rien */ }
          });
        });
      } catch (e) { /* rien */ }
      return 'ok';
    },

    reprendreSon: function () {
      try {
        Object.keys(distants).forEach(function (u) { if (distants[u].audio) distants[u].audio.play(); });
      } catch (e) { /* rien */ }
      sonBloque = false;
      return 'ok';
    }
  };
})();
