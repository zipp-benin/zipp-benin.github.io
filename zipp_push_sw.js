// Zipp — service worker : affiche les notifications envoyées par Zipp, même app fermée,
// et ouvre la bonne page quand on touche la notification.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

// Appels qui sonnent encore (id de l'appel → vrai) : la notification revient toutes les
// 4 secondes, avec vibration, comme un téléphone, jusqu'à ce qu'on réponde (40 s au plus).
var sonneries = {};
function attendre(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }

function arreterSonnerie(id) {
  sonneries[id] = false;
  return self.registration.getNotifications({ tag: 'appel-' + id }).then(function (ns) {
    ns.forEach(function (n) { n.close(); });
  }).catch(function () {});
}

// L'app affiche l'appel : la notification se tait.
self.addEventListener('message', function (e) {
  var m = e.data || {};
  if (m.type === 'appel-vu' && m.id) e.waitUntil(arreterSonnerie(m.id));
});

self.addEventListener('push', function (e) {
  var d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (x) {
    d = { texte: e.data ? e.data.text() : '' };
  }
  var etiquette = d.etiquette || '';
  if (etiquette.indexOf('appel-') === 0) {
    var id = etiquette.slice(6);
    var titre = d.titre || 'Appel Zipp';
    // « Appel manqué » ou « Appel pris par… » : on arrête de sonner et on le dit simplement.
    if (/^Appel (manqué|pris)/.test(titre) || !d.insistante) {
      e.waitUntil(arreterSonnerie(id).then(function () {
        return self.registration.showNotification(titre, {
          body: d.texte || '', icon: 'icons/Icon-192.png', badge: 'icons/Icon-maskable-192.png',
          tag: etiquette, renotify: false, data: { lien: d.lien || '' }
        });
      }));
      return;
    }
    e.waitUntil((async function () {
      // L'app est ouverte et regardée : l'écran d'appel sonne déjà, pas de doublon.
      var fenetres = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      var regardee = fenetres.some(function (f) {
        return f.url.indexOf(self.registration.scope) === 0 && f.focused && f.visibilityState === 'visible';
      });
      if (regardee) return;
      sonneries[id] = true;
      var options = {
        body: d.texte || 'Touche pour répondre.',
        icon: 'icons/Icon-192.png',
        badge: 'icons/Icon-maskable-192.png',
        tag: etiquette,
        renotify: true,
        requireInteraction: true,
        vibrate: [1000, 400, 1000, 400, 1000, 400, 1000],
        actions: [{ action: 'decrocher', title: 'Décrocher' }, { action: 'refuser', title: 'Refuser' }],
        data: { lien: d.lien || '', appel: id }
      };
      for (var i = 0; i < 10 && sonneries[id]; i++) {
        await self.registration.showNotification(titre, options);
        await attendre(4000);
      }
      if (sonneries[id]) {
        // Personne n'a répondu : on laisse « Appel manqué ».
        await arreterSonnerie(id);
        await self.registration.showNotification('Appel manqué', {
          body: titre.replace(/^Appel (vidéo )?de /, '') + ' a essayé de t\'appeler.',
          icon: 'icons/Icon-192.png', badge: 'icons/Icon-maskable-192.png',
          tag: etiquette, data: { lien: d.lien || '' }
        });
      }
      delete sonneries[id];
    })());
    return;
  }
  var options = {
    body: d.texte || '',
    icon: 'icons/Icon-192.png',
    badge: 'icons/Icon-maskable-192.png',
    requireInteraction: !!d.insistante,
    vibrate: d.insistante ? [500, 200, 500, 200, 500, 200, 500] : [200],
    data: { lien: d.lien || '' }
  };
  if (d.etiquette) {
    options.tag = d.etiquette;
    options.renotify = true;
  }
  e.waitUntil((async function () {
    // App ouverte et regardée : la fenêtre dans l'app suffit (pas de doublon), sauf pour les
    // alertes insistantes (nouvelle commande, offre de course) qui sonnent quand même.
    if (!d.insistante) {
      var fenetres = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      var regardee = fenetres.some(function (f) {
        return f.url.indexOf(self.registration.scope) === 0 && f.focused && f.visibilityState === 'visible';
      });
      if (regardee) return;
    }
    await self.registration.showNotification(d.titre || 'Zipp', options);
  })());
});

self.addEventListener('notificationclose', function (e) {
  var appel = e.notification.data && e.notification.data.appel;
  if (appel) sonneries[appel] = false;
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var lien = (e.notification.data && e.notification.data.lien) || '';
  var appel = e.notification.data && e.notification.data.appel;
  if (appel) {
    sonneries[appel] = false;
    // « Refuser » : on se tait (l'autre entend que ça ne répond pas).
    if (e.action === 'refuser') return;
  }
  // Un appel : l'app s'ouvre sur l'écran d'appel (« Décrocher » décroche tout de suite).
  var requete = appel ? '?appel=' + encodeURIComponent(appel) + (e.action === 'decrocher' ? '&decrocher=1' : '') : '';
  var cible = new URL('./' + requete + (lien ? '#' + lien : ''), self.registration.scope).href;
  e.waitUntil((async function () {
    var fenetres = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (var i = 0; i < fenetres.length; i++) {
      var f = fenetres[i];
      if (f.url.indexOf(self.registration.scope) === 0) {
        try { if ('navigate' in f) await f.navigate(cible); } catch (x) { /* rien */ }
        try { await f.focus(); } catch (x) { /* rien */ }
        return;
      }
    }
    await self.clients.openWindow(cible);
  })());
});
