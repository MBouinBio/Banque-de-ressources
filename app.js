/**
 * app.js — site public, en consultation seule
 *
 * Gère l'intégralité du frontend :
 *   1. Switch de langue FR/EN (texte de l'interface, persistance URL ?lang=)
 *   2. Modales (À propos, Signaler un problème) — ouverture/fermeture
 *   3. Sidebar mobile (empilement < 768px)
 *   4. Chargement de data.json (fichier statique) + affichage des
 *      cartes-ressources, paginé 12 par 12 ("Afficher plus")
 *   5. Les 9 filtres à facettes dynamiques généralisées : chaque filtre ne
 *      propose que les options compatibles avec les 8 autres, recalculé à
 *      chaque changement ; thème en logique ET, langue/mots-clés/concepts
 *      en OU ; recherche libre tenant compte des synonymes ; persistance de
 *      l'état des filtres dans l'URL ; tri par date d'ajout
 *
 * Ce site est en lecture seule et ne contacte aucun service Google : il
 * charge uniquement data.json, publié sur le dépôt par le projet privé
 * d'ajout de ressources. Il ne contient ni jeton ni code d'écriture.
 */

(function () {
  "use strict";

  /* =======================================================
     0. ÉTAT PARTAGÉ (déclaré en premier : utilisé dès la section langue)
     ======================================================= */
  let donneesChargees = false;

  // Données brutes reçues une seule fois au chargement, jamais re-fetchées
  // lors du filtrage (qui doit rester exclusivement local, cf. CDC).
  let toutesLesRessources = [];
  let referentielStructure = [];
  let referentielTypes = [];
  let referentielLangues = [];
  let referentielConcepts = [];
  let dateGeneration = "";

  // Table thème -> ligne de « structure » (icône, niveau, traduction), bâtie
  // une fois au chargement (les noms de thème sont uniques, cf. CDC).
  let tableThemes = new Map();

  // Synonymes : liste de { syn, off } en clés normalisées (sans casse ni accents).
  let indexSynonymes = [];
  // Groupes de synonymes (mot officiel + tous ses synonymes, normalisés) :
  // taper n'importe quel mot d'un groupe cherche tous les autres.
  let groupesSynonymes = [];
  // Fiche complète actuellement ouverte (identifiant de la ressource) ou null.
  let ficheCouranteId = null;
  // Historique du navigateur : chaque changement de filtre ajoute une étape.
  let historiqueActif = false;        // vrai une fois le premier affichage terminé
  let restaurationEnCours = false;    // vrai pendant un retour en arrière (aucune étape ajoutée)
  let forcerRemplacement = false;     // changement de langue : on modifie l'étape courante
  let rechercheOuverte = false;       // une saisie dans la recherche est en cours (une seule étape)
  let minuteurRecherche = null;
  // Texte réellement recherché : la saisie + les termes officiels de ses synonymes.
  let alternativesRecherche = [];

  let ressourcesAffichees = [];
  let nombreCartesVisibles = 0;

  // Ordre d'affichage des ressources (indépendant des 8 filtres) : "recent"
  // (par défaut, exigé par l'utilisatrice) ou "ancien". Repose sur la colonne
  // date_ajout au format AAAAMMJJ (ex. 20261003), directement comparable en
  // chaîne sans conversion.
  let ordreTri = "recent";

  // État courant des 8 filtres. Valeur unique (chaîne) pour les menus
  // déroulants à choix unique ; Set pour les catégories multi-sélection
  // (OU à l'intérieur d'une catégorie, ET entre catégories différentes).
  const filtres = {
    recherche: "",
    niveau: "",
    themes: new Set(),
    type: "",
    langues: new Set(),
    proposePar: "",
    etablissement: "",
    motsCles: new Set(),
    concepts: new Set()
  };

  /* =======================================================
     1. GESTION DE LA LANGUE (FR / EN)
     ======================================================= */
  const langToggle = document.getElementById("lang-toggle");
  const htmlEl = document.documentElement;

  function applyLang(lang) {
    htmlEl.setAttribute("data-lang", lang);
    htmlEl.setAttribute("lang", lang === "EN" ? "en" : "fr");
    langToggle.setAttribute("aria-checked", lang === "EN" ? "true" : "false");

    // Textes simples portés par data-fr / data-en
    document.querySelectorAll("[data-fr][data-en]").forEach((el) => {
      el.textContent = lang === "EN" ? el.dataset.en : el.dataset.fr;
    });

    // Placeholders portés par data-fr-placeholder / data-en-placeholder
    document.querySelectorAll("[data-fr-placeholder][data-en-placeholder]").forEach((el) => {
      el.setAttribute(
        "placeholder",
        lang === "EN" ? el.dataset.enPlaceholder : el.dataset.frPlaceholder
      );
    });

    // Blocs entiers bilingues (ex : modale "À propos")
    document.querySelectorAll("[data-lang-block]").forEach((el) => {
      el.hidden = el.getAttribute("data-lang-block") !== lang;
    });

    // Persistance dans l'URL (history.replaceState, comme exigé par le CDC)
    const params = new URLSearchParams(window.location.search);
    params.set("lang", lang);
    history.replaceState(history.state, "", "?" + params.toString());

    // Le filtre mots-clés dépend de la langue (vocabulaire différent, pas
    // une simple traduction d'étiquette) : on le réinitialise et on
    // recalcule ses options disponibles, puis on ré-applique les filtres.
    // Ignoré tant que les données n'ont pas encore été chargées.
    if (donneesChargees) {
      afficherDateMaj_();
      filtres.motsCles.clear();
      actualiserOptionsMotsCles_();
      forcerRemplacement = true;
      appliquerFiltres_();
      forcerRemplacement = false;
      if (ficheCouranteId !== null) reconstruireFicheOuverte_();
    }
  }

  langToggle.addEventListener("click", () => {
    if (donneesChargees && filtres.motsCles.size > 0) {
      const langActuelle = htmlEl.getAttribute("data-lang") === "EN" ? "EN" : "FR";
      const message = langActuelle === "EN"
        ? "Changing language will clear your selected keywords. Continue?"
        : "Changer de langue effacera votre sélection de mots-clés. Continuer ?";
      if (!window.confirm(message)) return;
    }
    const current = htmlEl.getAttribute("data-lang") === "EN" ? "EN" : "FR";
    applyLang(current === "EN" ? "FR" : "EN");
    // Le libellé du bouton de tri dépend à la fois de la langue et de
    // ordreTri : ne peut pas passer par le mécanisme générique data-fr/
    // data-en d'applyLang. Appelé ici (pas depuis applyLang elle-même, qui
    // est aussi invoquée une fois de façon synchrone dès le chargement du
    // script, avant que boutonTriToggle — déclaré en section 5 — n'existe).
    mettreAJourLibelleTri_();
  });

  // Lecture initiale de l'URL au chargement (?lang=EN)
  const initialParams = new URLSearchParams(window.location.search);
  const initialLang = initialParams.get("lang") === "EN" ? "EN" : "FR";
  applyLang(initialLang);

  /* =======================================================
     2. GESTION DES MODALES
     ======================================================= */
  function openModal(modalEl) {
    modalEl.hidden = false;
  }
  function closeModal(modalEl) {
    modalEl.hidden = true;
    // Fermer la fiche complète retire aussi son identifiant de l'adresse.
    if (modalEl.id === "modal-fiche") {
      ficheCouranteId = null;
      if (restaurationEnCours) return;
      if (history.state && history.state.fiche) {
        // l'ouverture de la fiche avait ajouté une étape : on la retire
        history.back();
      } else {
        const params = new URLSearchParams(window.location.search);
        if (params.has("fiche")) {
          params.delete("fiche");
          history.replaceState(null, "", "?" + params.toString());
        }
      }
    }
  }

  const modalAbout = document.getElementById("modal-about");
  const modalReport = document.getElementById("modal-report");
  const modalFiche = document.getElementById("modal-fiche");

  document.getElementById("btn-open-about").addEventListener("click", () => openModal(modalAbout));

  // Boutons "Signaler un problème" (cartes et fiche) et "Fiche complète" (cartes) :
  // délégation, donc valable aussi pour les cartes ajoutées plus tard.
  document.addEventListener("click", (event) => {
    const boutonSignaler = event.target.closest(".btn-open-report");
    if (boutonSignaler) {
      afficherRessourceSignalee_(boutonSignaler.dataset.id);
      openModal(modalReport);
      return;
    }
    const boutonFiche = event.target.closest(".btn-open-fiche");
    if (boutonFiche) ouvrirFiche_(boutonFiche.dataset.id);
  });

  // Fermeture : bouton dédié, clic sur l'overlay, ou touche Échap
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeModal(btn.closest(".modal-overlay"));
    });
  });

  document.querySelectorAll(".modal-overlay").forEach((overlay) => {
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeModal(overlay);
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      document.querySelectorAll(".modal-overlay:not([hidden])").forEach(closeModal);
    }
  });

  /* =======================================================
     3. SIDEBAR MOBILE (empilement < 768px)
     ======================================================= */
  const sidebarToggle = document.getElementById("sidebar-mobile-toggle");
  const sidebarContent = document.getElementById("sidebar-content");

  sidebarToggle.addEventListener("click", () => {
    const isCollapsed = sidebarContent.getAttribute("data-collapsed") === "true";
    sidebarContent.setAttribute("data-collapsed", isCollapsed ? "false" : "true");
    sidebarToggle.setAttribute("aria-expanded", isCollapsed ? "true" : "false");
  });

  // Sur mobile, la sidebar démarre repliée ; sur desktop, toujours visible.
  function initSidebarState() {
    if (window.innerWidth < 768) {
      sidebarContent.setAttribute("data-collapsed", "true");
    } else {
      sidebarContent.removeAttribute("data-collapsed");
    }
  }
  initSidebarState();
  window.addEventListener("resize", initSidebarState);

  /* =======================================================
     4. CHARGEMENT DES DONNÉES (data.json)
     ======================================================= */
  const URL_DONNEES = "data.json";
  const TAILLE_PAGE = 12; // Affichage 12 par 12, exigé par le CDC

  const grille = document.getElementById("card-grid");
  const compteurResultats = document.getElementById("result-count-number");
  const boutonAfficherPlus = document.getElementById("btn-load-more");
  const elDateMaj = document.getElementById("maj-date");

  /** Texte sans accents ni majuscules : base de la recherche et des synonymes. */
  function normaliser_(texte) {
    return String(texte === null || texte === undefined ? "" : texte)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  /** « Mise à jour : date de la dernière génération de data.json ». */
  function afficherDateMaj_() {
    if (!elDateMaj || !dateGeneration) return;
    const date = new Date(dateGeneration);
    if (isNaN(date.getTime())) return;
    const en = langueCourante_() === "EN";
    elDateMaj.textContent = (en ? "Last updated: " : "Mise à jour : ") +
      date.toLocaleDateString(en ? "en-GB" : "fr-FR", { day: "numeric", month: "long", year: "numeric" });
  }

  function afficherErreurChargement_() {
    const message = langueCourante_() === "EN"
      ? "The resources could not be loaded. Please check your connection and refresh the page."
      : "Les ressources n'ont pas pu être chargées. Vérifiez votre connexion et rafraîchissez la page.";
    grille.innerHTML = '<p class="card-grid__etat" role="alert">' + message + '</p>';
  }

  function chargerDonnees() {
    // cache: "no-cache" = le navigateur vérifie auprès du serveur si le fichier
    // a changé, sans le retélécharger s'il est identique.
    fetch(URL_DONNEES, { cache: "no-cache" })
      .then(function (reponse) {
        if (!reponse.ok) throw new Error("HTTP " + reponse.status);
        return reponse.json();
      })
      .then(function (donnees) {
        toutesLesRessources = donnees.ressources || [];
        referentielStructure = donnees.structure || [];
        referentielTypes = donnees.types || [];
        referentielLangues = donnees.langues || [];
        referentielConcepts = donnees.concepts || [];
        dateGeneration = donnees.genere || "";

        tableThemes = new Map();
        referentielStructure.forEach(function (ligne) {
          tableThemes.set(String(ligne.theme).trim().toLowerCase(), ligne);
        });

        indexSynonymes = [];
        groupesSynonymes = [];
        Object.keys(donnees.synonymes || {}).forEach(function (officiel) {
          const groupe = [normaliser_(officiel).trim()];
          donnees.synonymes[officiel].forEach(function (synonyme) {
            indexSynonymes.push({ syn: normaliser_(synonyme).trim(), off: normaliser_(officiel).trim() });
            const n = normaliser_(synonyme).trim();
            if (n && groupe.indexOf(n) === -1) groupe.push(n);
          });
          groupesSynonymes.push(groupe);
        });

        // Texte de recherche calculé une fois par ressource : URL, titre,
        // thèmes, mots-clés (FR et EN), types.
        toutesLesRessources.forEach(function (r) {
          r._recherche = normaliser_([r.url, r.titre, decouperListe_(r.theme).join(" "), decouperListe_(r.topic).join(" "),
            decouperListe_(r.mots_cles).join(" "), decouperListe_(r.keywords).join(" "),
            decouperListe_(r.type_fr).join(" "), decouperListe_(r.type_en).join(" ")].join(" | "));
        });
        donneesChargees = true;

        afficherDateMaj_();
        // Lien direct vers une fiche (?fiche=ID) : l'identifiant est retenu avant
        // le premier affichage, pour que l'adresse ne le perde pas.
        const idFiche = new URLSearchParams(window.location.search).get("fiche");
        if (idFiche && trouverRessourceParId_(idFiche)) ficheCouranteId = String(idFiche);
        restaurerFiltresDepuisUrl_();
        mettreAJourLibelleTri_();
        rafraichirToutesLesFacettes_();
        appliquerFiltres_();

        if (idFiche) {
          if (ficheCouranteId !== null) ouvrirFiche_(idFiche, true);
          else {
            const params = new URLSearchParams(window.location.search);
            params.delete("fiche");
            history.replaceState(null, "", "?" + params.toString());
          }
        }
        historiqueActif = true;
      })
      .catch(function () {
        afficherErreurChargement_();
      });
  }

  /**
   * Affiche le lot de cartes suivant (12 de plus), sans redessiner celles
   * déjà affichées — évite un clignotement visuel au clic sur "Afficher plus".
   */
  function afficherLotSuivant() {
    if (nombreCartesVisibles === 0) {
      grille.innerHTML = ""; // on retire le message "Chargement…"
    }

    if (ressourcesAffichees.length === 0) {
      grille.innerHTML = '<p class="card-grid__etat" data-fr="Aucune ressource ne correspond à ces critères." ' +
        'data-en="No resource matches these criteria.">Aucune ressource ne correspond à ces critères.</p>';
      boutonAfficherPlus.hidden = true;
      compteurResultats.textContent = "0";
      return;
    }

    const prochainLot = ressourcesAffichees.slice(nombreCartesVisibles, nombreCartesVisibles + TAILLE_PAGE);
    prochainLot.forEach(function (ressource) {
      grille.appendChild(construireCarteRessource_(ressource));
    });

    nombreCartesVisibles += prochainLot.length;
    compteurResultats.textContent = String(ressourcesAffichees.length);
    boutonAfficherPlus.hidden = nombreCartesVisibles >= ressourcesAffichees.length;

    // Applique immédiatement la langue courante aux nouvelles cartes
    // (titres/labels bilingues des nouveaux éléments injectés).
    appliquerLangueSurElement_(grille);
  }

  boutonAfficherPlus.addEventListener("click", afficherLotSuivant);

  /**
   * Découpe une valeur "colonne multi-valeurs" (liste déjà découpée dans data.json,
   * ou texte séparé par des virgules) en tableau de chaînes propres.
   */
  function decouperListe_(valeur) {
    if (Array.isArray(valeur)) {
      return valeur.map(function (item) { return String(item).trim(); }).filter(Boolean);
    }
    return String(valeur || "")
      .split(",")
      .map(function (item) { return item.trim(); })
      .filter(Boolean);
  }

  /**
   * Détermine la classe CSS de couleur (Annexe 2) à partir d'un intitulé
   * de niveau tel que "S3 SCI", "S6 bio 4", "S7 bio 4" ou "STS".
   */
  function classeNiveau_(niveau) {
    const texte = String(niveau || "").trim().toLowerCase();
    if (texte === "sts") return "bg-niveau-sts";
    const correspondance = texte.match(/^s([1-7])\b/);
    return correspondance ? "bg-niveau-s" + correspondance[1] : "bg-niveau-all";
  }

  /**
   * Retrouve la ligne du référentiel "structure" correspondant à un thème
   * donné. Les noms de thème sont uniques dans tout le référentiel (confirmé
   * par l'utilisatrice) : une simple correspondance par nom suffit, pas besoin
   * de croiser avec le niveau de la ressource.
   */
  function trouverLigneStructure_(theme) {
    return tableThemes.get(theme.trim().toLowerCase());
  }

  /**
   * Construit l'élément DOM d'une carte-ressource à partir d'une ligne
   * de données brute renvoyée par le backend.
   */
  function construireCarteRessource_(ressource) {
    const themes = decouperListe_(ressource.theme);

    const carte = document.createElement("article");
    carte.className = "card";

    // --- Image (avec repli automatique sur l'image par défaut) ---
    const imageWrap = document.createElement("div");
    imageWrap.className = "card__image-wrap";
    const image = document.createElement("img");
    image.className = "card__image";
    image.loading = "lazy";
    image.alt = "";
    image.src = ressource.image || "default-image.jpg";
    image.onerror = function () {
      image.onerror = null;
      image.src = "default-image.jpg";
    };
    imageWrap.appendChild(image);
    carte.appendChild(imageWrap);

    // --- Corps de la carte ---
    const corps = document.createElement("div");
    corps.className = "card__body";

    const titre = document.createElement("h2");
    titre.className = "card__title";
    titre.textContent = ressource.titre || "";
    corps.appendChild(titre);

    // --- Badges ---
    const badges = document.createElement("div");
    badges.className = "card__badges";

    // Badge 1 : un par thème, icône seule, couleur = niveau associé (CDC)
    themes.forEach(function (theme) {
      const ligneStructure = trouverLigneStructure_(theme);
      if (!ligneStructure) {
        console.warn('Aucune ligne "structure" ne correspond exactement au thème : "' + theme + '" (ressource : "' + ressource.titre + '")');
      } else if (!ligneStructure.icone) {
        console.warn('Le thème "' + theme + '" existe dans "structure" mais sa colonne icone est vide.');
      }
      const icone = ligneStructure ? ligneStructure.icone : "default-icon";
      const classeCouleur = ligneStructure ? classeNiveau_(ligneStructure.niveau) : "bg-niveau-all";

      const badge = document.createElement("span");
      badge.className = "badge badge--niveau " + classeCouleur;
      const nomTheme = (langueCourante_() === "EN" && ligneStructure && ligneStructure.topic) ? ligneStructure.topic : theme;
      badge.title = ligneStructure ? (ligneStructure.niveau + " – " + nomTheme) : nomTheme;
      badge.innerHTML = '<svg class="badge-icone" width="16" height="16" aria-hidden="true">' +
        '<use href="#' + icone + '"></use></svg>';
      badges.appendChild(badge);
    });

    // Badge 2 : type(s) de document (texte selon la langue active) — une
    // ressource peut avoir plusieurs types (ex : texte ET dessin humoristique).
    const typesFr = decouperListe_(ressource.type_fr);
    const typesEn = decouperListe_(ressource.type_en);
    typesFr.forEach(function (typeFr, index) {
      const typeEn = typesEn[index] || typeFr;
      const badgeType = document.createElement("span");
      badgeType.className = "badge badge--type";
      badgeType.setAttribute("data-fr", typeFr);
      badgeType.setAttribute("data-en", typeEn);
      badgeType.textContent = htmlEl.getAttribute("data-lang") === "EN" ? typeEn : typeFr;
      badges.appendChild(badgeType);
    });

    // Badge 3 : langue(s) (abréviation brute, ex: FR, EN, NL) — une ressource
    // peut être bilingue.
    decouperListe_(ressource.langue).forEach(function (langue) {
      const badgeLangue = document.createElement("span");
      badgeLangue.className = "badge badge--langue";
      badgeLangue.textContent = langue;
      badges.appendChild(badgeLangue);
    });

    corps.appendChild(badges);

    // --- Métadonnées (proposé par — établissement) ---
    const meta = document.createElement("p");
    meta.className = "card__meta";
    meta.textContent = [ressource.propose_par, ressource.etablissement].filter(Boolean).join(" — ");
    corps.appendChild(meta);

    // --- Pied de carte : "Signaler un problème" (gauche) et "Fiche complète" (droite) ---
    // Les deux boutons sont branchés par délégation au §2.
    const pied = document.createElement("div");
    pied.className = "card__footer";

    const boutonSignaler = document.createElement("button");
    boutonSignaler.type = "button";
    boutonSignaler.className = "card__report-btn btn-open-report";
    boutonSignaler.dataset.id = String(ressource.id);
    boutonSignaler.setAttribute("data-fr", "Signaler un problème");
    boutonSignaler.setAttribute("data-en", "Report a problem");
    boutonSignaler.textContent = htmlEl.getAttribute("data-lang") === "EN" ? "Report a problem" : "Signaler un problème";
    pied.appendChild(boutonSignaler);

    const boutonFiche = document.createElement("button");
    boutonFiche.type = "button";
    boutonFiche.className = "card__fiche-btn btn-open-fiche";
    boutonFiche.dataset.id = String(ressource.id);
    boutonFiche.setAttribute("data-fr", "Fiche complète");
    boutonFiche.setAttribute("data-en", "Full record");
    boutonFiche.textContent = htmlEl.getAttribute("data-lang") === "EN" ? "Full record" : "Fiche complète";
    pied.appendChild(boutonFiche);

    corps.appendChild(pied);

    // Lien cliquable vers la ressource elle-même (sur l'image et le titre)
    if (ressource.url) {
      imageWrap.style.cursor = "pointer";
      titre.style.cursor = "pointer";
      const ouvrirRessource = function () { window.open(ressource.url, "_blank", "noopener"); };
      imageWrap.addEventListener("click", ouvrirRessource);
      titre.addEventListener("click", ouvrirRessource);
    }

    carte.appendChild(corps);
    return carte;
  }

  /**
   * Ré-applique la traduction FR/EN sur un sous-arbre du DOM (utilisé après
   * l'injection de nouvelles cartes, qui portent aussi des attributs
   * data-fr/data-en pour le badge type et le bouton signaler).
   */
  function appliquerLangueSurElement_(racine) {
    const lang = htmlEl.getAttribute("data-lang") === "EN" ? "EN" : "FR";
    racine.querySelectorAll("[data-fr][data-en]").forEach(function (el) {
      el.textContent = lang === "EN" ? el.dataset.en : el.dataset.fr;
    });
  }

  /* =======================================================
     5. LES 8 FILTRES — facettes dynamiques généralisées
     ======================================================= */
  const elFiltreRecherche = document.getElementById("filter-search");
  const elFiltreNiveau = document.getElementById("filter-niveau");
  const elFiltreTheme = document.getElementById("filter-theme");
  const elFiltreType = document.getElementById("filter-type");
  const elFiltreLangue = document.getElementById("filter-langue");
  const elFiltreProposePar = document.getElementById("filter-propose-par");
  const elFiltreEtablissement = document.getElementById("filter-etablissement");
  const elFiltreMotsCles = document.getElementById("filter-keywords");
  const elGroupeConcepts = document.getElementById("filter-group-concepts");
  const elFiltreConcepts = document.getElementById("filter-concepts");
  const boutonReset = document.getElementById("btn-reset-filters");
  const boutonTriToggle = document.getElementById("btn-toggle-tri");

  function langueCourante_() {
    return htmlEl.getAttribute("data-lang") === "EN" ? "EN" : "FR";
  }

  /**
   * Détermine si une ressource correspond à l'état actuel des filtres.
   * @param {string|null} facetteIgnoree - nom du filtre à ignorer dans ce
   *   calcul ("niveau", "themes", "concepts", "type", "langues", "proposePar",
   *   "etablissement", "motsCles"), ou null pour appliquer tous les filtres.
   *   Utilisé pour les facettes dynamiques : chaque filtre calcule ses
   *   propres options disponibles en ignorant SA propre sélection, mais en
   *   tenant compte de tous les autres filtres actifs.
   */
  function correspondAuxFiltres_(r, facetteIgnoree) {
    // Recherche libre : sans tenir compte de la casse ni des accents ; la
    // saisie OU l'un des termes officiels dont elle est un synonyme suffit.
    if (alternativesRecherche.length) {
      const trouve = alternativesRecherche.some(function (terme) { return r._recherche.indexOf(terme) !== -1; });
      if (!trouve) return false;
    }

    if (facetteIgnoree !== "niveau" && filtres.niveau &&
        decouperListe_(r.niveau).indexOf(filtres.niveau) === -1) return false;

    // Thème : logique ET — la ressource doit avoir TOUS les thèmes cochés
    // (transversalité pédagogique, cf. décision actée avec l'utilisatrice).
    if (facetteIgnoree !== "themes" && filtres.themes.size > 0) {
      const themesRessource = decouperListe_(r.theme);
      const tousPresents = Array.from(filtres.themes).every(function (t) { return themesRessource.indexOf(t) !== -1; });
      if (!tousPresents) return false;
    }

    if (facetteIgnoree !== "type" && filtres.type &&
        decouperListe_(r.type_fr).indexOf(filtres.type) === -1) return false;

    // Concepts transversaux : logique OU, comme les mots-clés.
    if (facetteIgnoree !== "concepts" && filtres.concepts.size > 0) {
      const conceptsRessource = decouperListe_(r.concepts_transversaux);
      const auMoinsUn = Array.from(filtres.concepts).some(function (c) { return conceptsRessource.indexOf(c) !== -1; });
      if (!auMoinsUn) return false;
    }

    // Langue : logique OU — FR ou EN affiche les deux (CDC confirmé).
    if (facetteIgnoree !== "langues" && filtres.langues.size > 0) {
      const languesRessource = decouperListe_(r.langue);
      const auMoinsUne = Array.from(filtres.langues).some(function (l) { return languesRessource.indexOf(l) !== -1; });
      if (!auMoinsUne) return false;
    }

    if (facetteIgnoree !== "proposePar" && filtres.proposePar &&
        String(r.propose_par || "").trim() !== filtres.proposePar) return false;

    if (facetteIgnoree !== "etablissement" && filtres.etablissement &&
        String(r.etablissement || "").trim() !== filtres.etablissement) return false;

    // Mots-clés : logique OU (CDC confirmé).
    if (facetteIgnoree !== "motsCles" && filtres.motsCles.size > 0) {
      const champ = langueCourante_() === "EN" ? "keywords" : "mots_cles";
      const motsRessource = decouperListe_(r[champ]);
      const auMoinsUn = Array.from(filtres.motsCles).some(function (m) { return motsRessource.indexOf(m) !== -1; });
      if (!auMoinsUn) return false;
    }

    return true;
  }

  /**
   * Ressources compatibles avec tous les filtres actifs SAUF la facette
   * indiquée — c'est la base de calcul de chaque liste d'options.
   */
  function calculerCandidatsPourFacette_(facetteIgnoree) {
    return toutesLesRessources.filter(function (r) { return correspondAuxFiltres_(r, facetteIgnoree); });
  }

  /**
   * Construit un <label><input type="checkbox">libellé</label>, utilisé
   * pour les filtres langue et mots-clés.
   */
  function construireCaseACocher_(valeur, libelle, onChange) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = valeur;
    input.addEventListener("change", function () { onChange(input.checked); });
    label.appendChild(input);
    label.appendChild(document.createTextNode(" " + libelle));
    return label;
  }

  // --- 2. Niveau : liste déroulante, uniquement les niveaux compatibles ---
  function actualiserOptionsNiveau_() {
    const candidats = calculerCandidatsPourFacette_("niveau");
    const disponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r.niveau).forEach(function (n) { if (disponibles.indexOf(n) === -1) disponibles.push(n); });
    });

    if (filtres.niveau && disponibles.indexOf(filtres.niveau) === -1) filtres.niveau = "";

    // Ordre d'apparition dans le référentiel, filtré aux valeurs disponibles.
    const ordre = [];
    referentielStructure.forEach(function (l) {
      const n = String(l.niveau || "").trim();
      if (disponibles.indexOf(n) !== -1 && ordre.indexOf(n) === -1) ordre.push(n);
    });

    elFiltreNiveau.innerHTML = '<option value="" data-fr="Tous les niveaux" data-en="All levels">Tous les niveaux</option>';
    ordre.forEach(function (n) {
      const option = document.createElement("option");
      option.value = n;
      option.textContent = n;
      option.style.backgroundColor = couleurDeNiveau_(n);
      option.style.color = "#1e293b";
      elFiltreNiveau.appendChild(option);
    });
    elFiltreNiveau.value = filtres.niveau;
    elFiltreNiveau.style.backgroundColor = filtres.niveau ? couleurDeNiveau_(filtres.niveau) : "";
    elFiltreNiveau.style.color = filtres.niveau ? "#1e293b" : "";
  }

  /**
   * Lit la couleur de fond réelle (Annexe 2) associée à un niveau, via la
   * variable CSS correspondante — évite de dupliquer la palette en JS.
   * NOTE : le style des <option> d'un <select> natif n'est pas garanti sur
   * tous les navigateurs (Safari macOS/iOS l'ignore souvent) ; c'est une
   * limitation de la plateforme, pas un bug de cette fonction.
   */
  function couleurDeNiveau_(niveau) {
    const nomVariable = "--" + classeNiveau_(niveau);
    return getComputedStyle(document.documentElement).getPropertyValue(nomVariable).trim();
  }

  // --- 3. Thème : étiquettes, uniquement les thèmes compatibles ---
  function actualiserOptionsTheme_() {
    const candidats = calculerCandidatsPourFacette_("themes");
    const disponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r.theme).forEach(function (t) { if (disponibles.indexOf(t) === -1) disponibles.push(t); });
    });

    Array.from(filtres.themes).forEach(function (t) {
      if (disponibles.indexOf(t) === -1) filtres.themes.delete(t);
    });

    elFiltreTheme.innerHTML = "";
    referentielStructure.forEach(function (ligne) {
      if (disponibles.indexOf(ligne.theme) === -1) return;

      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip " + classeNiveau_(ligne.niveau);
      chip.setAttribute("aria-pressed", filtres.themes.has(ligne.theme) ? "true" : "false");
      chip.dataset.theme = ligne.theme;

      const icone = ligne.icone || "default-icon";
      chip.innerHTML =
        '<svg width="14" height="14" aria-hidden="true"><use href="#' + icone + '"></use></svg>' +
        '<span data-fr="' + ligne.theme + '" data-en="' + (ligne.topic || ligne.theme) + '">' +
        (langueCourante_() === "EN" ? (ligne.topic || ligne.theme) : ligne.theme) + '</span>';

      chip.addEventListener("click", function () {
        const actif = chip.getAttribute("aria-pressed") === "true";
        chip.setAttribute("aria-pressed", String(!actif));
        if (actif) filtres.themes.delete(ligne.theme);
        else filtres.themes.add(ligne.theme);
        surChangementFiltre_();
      });

      elFiltreTheme.appendChild(chip);
    });
  }

  // --- 3 bis. Concepts transversaux : cases à cocher (OU), uniquement les concepts présents ---
  function actualiserOptionsConcepts_() {
    const candidats = calculerCandidatsPourFacette_("concepts");
    const disponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r.concepts_transversaux).forEach(function (c) { if (disponibles.indexOf(c) === -1) disponibles.push(c); });
    });

    Array.from(filtres.concepts).forEach(function (c) {
      if (disponibles.indexOf(c) === -1) filtres.concepts.delete(c);
    });

    // Tant qu'aucune ressource n'a de concept, le filtre entier est masqué.
    const aucunConceptDansLaBase = !toutesLesRessources.some(function (r) { return decouperListe_(r.concepts_transversaux).length > 0; });
    elGroupeConcepts.hidden = aucunConceptDansLaBase;

    elFiltreConcepts.innerHTML = "";
    referentielConcepts.forEach(function (ligne) {
      if (disponibles.indexOf(ligne.concept_fr) === -1) return;
      const libelle = langueCourante_() === "EN" ? (ligne.concept_en || ligne.concept_fr) : ligne.concept_fr;
      const caseACocher = construireCaseACocher_(ligne.concept_fr, libelle, function (coche) {
        if (coche) filtres.concepts.add(ligne.concept_fr); else filtres.concepts.delete(ligne.concept_fr);
        surChangementFiltre_();
      });
      caseACocher.querySelector("input").checked = filtres.concepts.has(ligne.concept_fr);
      elFiltreConcepts.appendChild(caseACocher);
    });
  }

  // --- 4. Type de contenu : liste déroulante, uniquement les types compatibles ---
  function actualiserOptionsType_() {
    const candidats = calculerCandidatsPourFacette_("type");
    const disponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r.type_fr).forEach(function (t) { if (disponibles.indexOf(t) === -1) disponibles.push(t); });
    });

    if (filtres.type && disponibles.indexOf(filtres.type) === -1) filtres.type = "";

    elFiltreType.innerHTML = '<option value="" data-fr="Tous les types" data-en="All types">Tous les types</option>';
    referentielTypes.forEach(function (ligne) {
      if (disponibles.indexOf(ligne.fr) === -1) return;
      const option = document.createElement("option");
      option.value = ligne.fr;
      option.setAttribute("data-fr", ligne.fr);
      option.setAttribute("data-en", ligne.en);
      option.textContent = langueCourante_() === "EN" ? ligne.en : ligne.fr;
      elFiltreType.appendChild(option);
    });
    elFiltreType.value = filtres.type;
  }

  // --- 5. Langue : cases à cocher, uniquement les langues compatibles ---
  function actualiserOptionsLangue_() {
    const candidats = calculerCandidatsPourFacette_("langues");
    const disponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r.langue).forEach(function (l) { if (disponibles.indexOf(l) === -1) disponibles.push(l); });
    });

    Array.from(filtres.langues).forEach(function (l) {
      if (disponibles.indexOf(l) === -1) filtres.langues.delete(l);
    });

    elFiltreLangue.innerHTML = "";
    referentielLangues.forEach(function (ligne) {
      const abrev = ligne.code;
      if (disponibles.indexOf(abrev) === -1) return;
      const caseACocher = construireCaseACocher_(abrev, abrev, function (coche) {
        if (coche) filtres.langues.add(abrev); else filtres.langues.delete(abrev);
        surChangementFiltre_();
      });
      caseACocher.querySelector("input").checked = filtres.langues.has(abrev);
      elFiltreLangue.appendChild(caseACocher);
    });
  }

  /**
   * Remplit un <select> à partir d'une liste de ressources déjà filtrées
   * (candidats), pour les colonnes sans référentiel dédié (propose_par,
   * etablissement).
   */
  function remplirSelectDepuisListe_(select, candidats, cle, labelFr, labelEn, cleFiltre) {
    const valeurs = [];
    candidats.forEach(function (r) {
      const v = String(r[cle] || "").trim();
      if (v && valeurs.indexOf(v) === -1) valeurs.push(v);
    });
    valeurs.sort(function (a, b) { return a.localeCompare(b, "fr"); });

    if (filtres[cleFiltre] && valeurs.indexOf(filtres[cleFiltre]) === -1) filtres[cleFiltre] = "";

    select.innerHTML = "";
    const optionTous = document.createElement("option");
    optionTous.value = "";
    optionTous.setAttribute("data-fr", labelFr);
    optionTous.setAttribute("data-en", labelEn);
    optionTous.textContent = langueCourante_() === "EN" ? labelEn : labelFr;
    select.appendChild(optionTous);

    valeurs.forEach(function (v) {
      const option = document.createElement("option");
      option.value = v;
      option.textContent = v;
      select.appendChild(option);
    });
    select.value = filtres[cleFiltre] || "";
  }

  // --- 6. Proposé par / 7. Établissement : listes déroulantes réactives ---
  function actualiserOptionsProposePar_() {
    remplirSelectDepuisListe_(elFiltreProposePar, calculerCandidatsPourFacette_("proposePar"),
      "propose_par", "Tous les contributeurs", "All contributors", "proposePar");
  }
  function actualiserOptionsEtablissement_() {
    remplirSelectDepuisListe_(elFiltreEtablissement, calculerCandidatsPourFacette_("etablissement"),
      "etablissement", "Tous les établissements", "All schools", "etablissement");
  }

  // --- 8. Mots-clés : boîte réductrice, uniquement les mots compatibles ---
  function actualiserOptionsMotsCles_() {
    const champ = langueCourante_() === "EN" ? "keywords" : "mots_cles";
    const candidats = calculerCandidatsPourFacette_("motsCles");

    const motsDisponibles = [];
    candidats.forEach(function (r) {
      decouperListe_(r[champ]).forEach(function (mot) {
        if (motsDisponibles.indexOf(mot) === -1) motsDisponibles.push(mot);
      });
    });
    motsDisponibles.sort(function (a, b) { return a.localeCompare(b, langueCourante_() === "EN" ? "en" : "fr"); });

    Array.from(filtres.motsCles).forEach(function (mot) {
      if (motsDisponibles.indexOf(mot) === -1) filtres.motsCles.delete(mot);
    });

    elFiltreMotsCles.innerHTML = "";
    if (motsDisponibles.length === 0) {
      const vide = document.createElement("p");
      vide.style.margin = "0";
      vide.style.color = "var(--color-text-muted)";
      vide.setAttribute("data-fr", "Aucun mot-clé disponible avec ces filtres.");
      vide.setAttribute("data-en", "No keyword available with these filters.");
      vide.textContent = langueCourante_() === "EN" ? "No keyword available with these filters." : "Aucun mot-clé disponible avec ces filtres.";
      elFiltreMotsCles.appendChild(vide);
      return;
    }

    motsDisponibles.forEach(function (mot) {
      const caseACocher = construireCaseACocher_(mot, mot, function (coche) {
        if (coche) filtres.motsCles.add(mot); else filtres.motsCles.delete(mot);
        surChangementFiltre_();
      });
      caseACocher.querySelector("input").checked = filtres.motsCles.has(mot);
      elFiltreMotsCles.appendChild(caseACocher);
    });
  }

  /**
   * Reconstruit les filtres, chacun ne proposant que les options
   * compatibles avec l'état actuel des autres — facettes dynamiques
   * généralisées à l'ensemble des filtres (décision actée avec l'utilisatrice).
   */
  function rafraichirToutesLesFacettes_() {
    actualiserOptionsNiveau_();
    actualiserOptionsTheme_();
    actualiserOptionsConcepts_();
    actualiserOptionsType_();
    actualiserOptionsLangue_();
    actualiserOptionsProposePar_();
    actualiserOptionsEtablissement_();
    actualiserOptionsMotsCles_();
  }

  /**
   * Compare deux ressources par date_ajout (AAAAMMJJ), selon ordreTri.
   * Comparaison de chaînes directe : le format est construit pour que
   * l'ordre lexicographique coïncide avec l'ordre chronologique.
   */
  function comparerParDate_(a, b) {
    const da = String(a.date_ajout || "");
    const db = String(b.date_ajout || "");
    if (da === db) return 0;
    return ordreTri === "ancien" ? (da < db ? -1 : 1) : (da < db ? 1 : -1);
  }

  /**
   * Applique l'ensemble des filtres, trie le résultat (date_ajout), réaffiche
   * la grille depuis le début, et met à jour l'URL.
   */
  function appliquerFiltres_() {
    ressourcesAffichees = toutesLesRessources
      .filter(function (r) { return correspondAuxFiltres_(r, null); })
      .sort(comparerParDate_);
    nombreCartesVisibles = 0;
    afficherLotSuivant();
    actualiserUrlFiltres_();
  }

  /**
   * À appeler à chaque changement de n'importe quel filtre : reconstruit
   * toutes les facettes (chacune peut désormais dépendre de toutes les
   * autres), puis applique le résultat à la grille.
   */
  function surChangementFiltre_() {
    rafraichirToutesLesFacettes_();
    appliquerFiltres_();
  }

  /**
   * Persiste l'état des filtres dans l'URL (history.replaceState), pour
   * qu'un lien partagé restaure la même vue.
   */
  /** Renseigne dans `params` tous les paramètres qui décrivent l'état des filtres. */
  function construireParamsFiltres_(params) {
    const definir = function (cle, valeur) {
      if (valeur) params.set(cle, valeur); else params.delete(cle);
    };
    definir("q", filtres.recherche);
    definir("niveau", filtres.niveau);
    definir("theme", Array.from(filtres.themes).join(","));
    definir("concepts", Array.from(filtres.concepts).join(","));
    definir("type", filtres.type);
    definir("langue", Array.from(filtres.langues).join(","));
    definir("par", filtres.proposePar);
    definir("etablissement", filtres.etablissement);
    definir("motscles", Array.from(filtres.motsCles).join(","));
    // Tri : paramètre absent de l'URL quand c'est la valeur par défaut
    // ("recent"), pour ne pas alourdir les liens partagés inutilement.
    definir("tri", ordreTri !== "recent" ? ordreTri : "");
    return params;
  }

  /** Clé comparable d'une adresse, sans la fiche ouverte ni la langue. */
  function cleFiltresDepuis_(recherche) {
    const p = new URLSearchParams(recherche);
    p.delete("fiche"); p.delete("lang");
    return Array.from(p.entries()).sort().map(function (e) { return e.join("="); }).join("&");
  }

  /**
   * Persiste l'état des filtres dans l'URL, pour qu'un lien partagé restaure
   * la même vue, et ajoute une étape à l'historique du navigateur (bouton
   * « Précédent ») à chaque changement. Une saisie dans la recherche ne compte
   * que pour une étape, tant qu'on n'arrête pas de taper.
   */
  function actualiserUrlFiltres_() {
    const params = new URLSearchParams(window.location.search);
    construireParamsFiltres_(params);
    params.set("lang", langueCourante_());
    if (ficheCouranteId === null) params.delete("fiche");
    const nouvelle = "?" + params.toString();
    if (nouvelle === window.location.search) return;

    const pousser = historiqueActif && !restaurationEnCours && !forcerRemplacement;
    if (!pousser) { history.replaceState(history.state, "", nouvelle); return; }

    const sansQ = function (recherche) { const c = new URLSearchParams(recherche); c.delete("q"); c.delete("lang"); return c.toString(); };
    const rechercheSeule = sansQ(window.location.search) === sansQ(nouvelle);
    if (rechercheSeule) {
      if (rechercheOuverte) history.replaceState(null, "", nouvelle);
      else { history.pushState(null, "", nouvelle); rechercheOuverte = true; }
      clearTimeout(minuteurRecherche);
      minuteurRecherche = setTimeout(function () { rechercheOuverte = false; }, 800);
    } else {
      history.pushState(null, "", nouvelle);
      rechercheOuverte = false;
      clearTimeout(minuteurRecherche);
    }
  }

  /**
   * Bouton « Précédent » / « Suivant » du navigateur : on rétablit les filtres
   * (et la fiche ouverte) de l'étape retrouvée, sans ajouter d'étape.
   */
  window.addEventListener("popstate", function () {
    if (!donneesChargees) return;
    restaurationEnCours = true;
    try {
      const idVoulu = new URLSearchParams(window.location.search).get("fiche");
      // la fiche attendue est connue avant de restaurer les filtres, pour que l'adresse la garde
      ficheCouranteId = idVoulu && trouverRessourceParId_(idVoulu) ? idVoulu : null;
      const cleUrl = cleFiltresDepuis_(window.location.search);
      const cleActuelle = cleFiltresDepuis_(construireParamsFiltres_(new URLSearchParams()).toString());
      if (cleUrl !== cleActuelle) {
        viderTousLesFiltres_();
        restaurerFiltresDepuisUrl_();
        mettreAJourLibelleTri_();
        rafraichirToutesLesFacettes_();
        appliquerFiltres_();
      }
      if (ficheCouranteId !== null) {
        ouvrirFiche_(ficheCouranteId, true);
      } else if (!modalFiche.hidden) {
        modalFiche.hidden = true;
      }
      // l'adresse retrouvée peut avoir une autre langue que l'affichage actuel
      const p = new URLSearchParams(window.location.search);
      if (p.get("lang") !== langueCourante_()) {
        p.set("lang", langueCourante_());
        history.replaceState(history.state, "", "?" + p.toString());
      }
    } finally {
      restaurationEnCours = false;
    }
  });

  /**
   * Restaure l'état des filtres depuis les paramètres d'URL au premier
   * chargement. Ne touche pas au DOM directement : rafraichirToutesLesFacettes_
   * (appelé juste après) reflète cet état sur chaque contrôle.
   */
  function restaurerFiltresDepuisUrl_() {
    const params = new URLSearchParams(window.location.search);

    definirRecherche_(params.get("q") || "");
    elFiltreRecherche.value = filtres.recherche;

    filtres.niveau = params.get("niveau") || "";
    (params.get("theme") || "").split(",").filter(Boolean).forEach(function (t) { filtres.themes.add(t); });
    (params.get("concepts") || "").split(",").filter(Boolean).forEach(function (c) { filtres.concepts.add(c); });
    filtres.type = params.get("type") || "";
    (params.get("langue") || "").split(",").filter(Boolean).forEach(function (l) { filtres.langues.add(l); });
    filtres.proposePar = params.get("par") || "";
    filtres.etablissement = params.get("etablissement") || "";
    (params.get("motscles") || "").split(",").filter(Boolean).forEach(function (m) { filtres.motsCles.add(m); });

    ordreTri = params.get("tri") === "ancien" ? "ancien" : "recent";
  }

  /**
   * Mémorise la saisie et calcule les termes recherchés : la saisie normalisée,
   * plus tous les mots des groupes de synonymes auxquels elle correspond
   * (exactement, ou en début de mot dès 3 lettres, pour suivre la frappe).
   * Symétrique : « cochon » retrouve « porc » et « porc » retrouve « cochon ».
   */
  function definirRecherche_(texte) {
    filtres.recherche = String(texte || "").trim();
    const q = normaliser_(filtres.recherche).trim();
    alternativesRecherche = [];
    if (!q) return;
    alternativesRecherche.push(q);
    // Symétrique : si la saisie correspond à un mot du groupe (le terme officiel
    // OU l'un de ses synonymes), tous les mots du groupe sont recherchés.
    groupesSynonymes.forEach(function (groupe) {
      const correspond = groupe.some(function (mot) {
        return mot === q || (q.length >= 3 && mot.indexOf(q) === 0);
      });
      if (!correspond) return;
      groupe.forEach(function (mot) {
        if (mot && alternativesRecherche.indexOf(mot) === -1) alternativesRecherche.push(mot);
      });
    });
  }

  // --- Écouteurs des filtres simples (texte + menus déroulants) ---
  elFiltreRecherche.addEventListener("input", function () {
    definirRecherche_(elFiltreRecherche.value);
    surChangementFiltre_();
  });
  elFiltreNiveau.addEventListener("change", function () {
    filtres.niveau = elFiltreNiveau.value;
    surChangementFiltre_();
  });
  elFiltreType.addEventListener("change", function () {
    filtres.type = elFiltreType.value;
    surChangementFiltre_();
  });
  elFiltreProposePar.addEventListener("change", function () {
    filtres.proposePar = elFiltreProposePar.value;
    surChangementFiltre_();
  });
  elFiltreEtablissement.addEventListener("change", function () {
    filtres.etablissement = elFiltreEtablissement.value;
    surChangementFiltre_();
  });

  /**
   * Met à jour le libellé du bouton de tri selon la langue courante ET
   * l'ordre actif — ne peut pas reposer sur le mécanisme générique
   * data-fr/data-en (qui ignore l'état ordreTri), donc recalculé ici.
   */
  function mettreAJourLibelleTri_() {
    const lang = langueCourante_();
    if (ordreTri === "recent") {
      boutonTriToggle.textContent = lang === "EN" ? "Sort: newest first" : "Trier : plus récent d'abord";
    } else {
      boutonTriToggle.textContent = lang === "EN" ? "Sort: oldest first" : "Trier : plus ancien d'abord";
    }
  }

  // Le tri n'affecte aucune facette (les options disponibles des 8 filtres
  // ne changent pas selon l'ordre d'affichage) : on appelle directement
  // appliquerFiltres_(), pas surChangementFiltre_().
  boutonTriToggle.addEventListener("click", function () {
    ordreTri = ordreTri === "recent" ? "ancien" : "recent";
    mettreAJourLibelleTri_();
    appliquerFiltres_();
  });

  /** Efface tous les filtres (sans recalculer l'affichage). */
  function viderTousLesFiltres_() {
    definirRecherche_("");
    filtres.niveau = "";
    filtres.themes.clear();
    filtres.concepts.clear();
    filtres.type = "";
    filtres.langues.clear();
    filtres.proposePar = "";
    filtres.etablissement = "";
    filtres.motsCles.clear();
    elFiltreRecherche.value = "";
  }

  boutonReset.addEventListener("click", function () {
    viderTousLesFiltres_();
    rafraichirToutesLesFacettes_();
    appliquerFiltres_();
  });

  /* =======================================================
     9. FICHE COMPLÈTE D'UNE RESSOURCE (fenêtre)
     ======================================================= */

  function trouverRessourceParId_(id) {
    return toutesLesRessources.find(function (r) { return String(r.id) === String(id); });
  }

  /** Texte au survol d'un élément cliquable de la fiche. */
  function texteSurvol_(facette) {
    const fr = {
      theme: "Cliquez pour afficher toutes les ressources de ce thème",
      type: "Cliquez pour afficher toutes les ressources de ce type",
      langue: "Cliquez pour afficher toutes les ressources dans cette langue",
      concept: "Cliquez pour afficher toutes les ressources avec ce concept",
      motCle: "Cliquez pour afficher toutes les ressources avec ce mot-clé",
      auteur: "Cliquez pour afficher toutes les ressources proposées par cette personne",
      etablissement: "Cliquez pour afficher toutes les ressources de cet établissement"
    };
    const en = {
      theme: "Click to show all resources with this theme",
      type: "Click to show all resources of this type",
      langue: "Click to show all resources in this language",
      concept: "Click to show all resources with this concept",
      motCle: "Click to show all resources with this keyword",
      auteur: "Click to show all resources proposed by this person",
      etablissement: "Click to show all resources from this school"
    };
    return (langueCourante_() === "EN" ? en : fr)[facette];
  }

  /** Remplace tous les filtres par celui qui a été cliqué dans la fiche. */
  function filtrerDepuisFiche_(facette, valeur) {
    viderTousLesFiltres_();
    if (facette === "theme") filtres.themes.add(valeur);
    else if (facette === "type") filtres.type = valeur;
    else if (facette === "langue") filtres.langues.add(valeur);
    else if (facette === "concept") filtres.concepts.add(valeur);
    else if (facette === "motCle") filtres.motsCles.add(valeur);
    else if (facette === "auteur") filtres.proposePar = valeur;
    else if (facette === "etablissement") filtres.etablissement = valeur;
    // On masque la fiche sans toucher à l'historique : l'étape de la fiche reste,
    // et « Précédent » ramène à la fiche, puis à la liste d'avant.
    modalFiche.hidden = true;
    ficheCouranteId = null;
    surChangementFiltre_();
    window.scrollTo({ top: 0 });
  }

  function creerBoutonFiltreFiche_(facette, valeur, classe) {
    const bouton = document.createElement("button");
    bouton.type = "button";
    bouton.className = "fiche__tag " + (classe || "");
    bouton.title = texteSurvol_(facette);
    bouton.addEventListener("click", function () { filtrerDepuisFiche_(facette, valeur); });
    return bouton;
  }

  function ajouterSectionFiche_(conteneur, titreFr, titreEn, noeud) {
    const section = document.createElement("section");
    section.className = "fiche__section";
    const h = document.createElement("h3");
    h.textContent = langueCourante_() === "EN" ? titreEn : titreFr;
    section.appendChild(h);
    section.appendChild(noeud);
    conteneur.appendChild(section);
  }

  function construireFiche_(r) {
    const en = langueCourante_() === "EN";
    const conteneur = document.getElementById("fiche-contenu");
    conteneur.innerHTML = "";

    // --- Image + titre (cliquables : ouvrent la ressource) ---
    const imageWrap = document.createElement("div");
    imageWrap.className = "fiche__image-wrap";
    const image = document.createElement("img");
    image.className = "fiche__image";
    image.alt = "";
    image.src = r.image || "default-image.jpg";
    image.onerror = function () { image.onerror = null; image.src = "default-image.jpg"; };
    imageWrap.appendChild(image);
    conteneur.appendChild(imageWrap);

    const titre = document.createElement("h2");
    titre.className = "fiche__titre";
    titre.id = "modal-fiche-title";
    titre.textContent = r.titre || "";
    conteneur.appendChild(titre);

    const actions = document.createElement("div");
    actions.className = "fiche__actions";

    if (r.url) {
      const ouvrir = function () { window.open(r.url, "_blank", "noopener"); };
      imageWrap.style.cursor = "pointer";
      imageWrap.addEventListener("click", ouvrir);
      const lien = document.createElement("button");
      lien.type = "button";
      lien.className = "btn btn--primary";
      lien.textContent = en ? "Open the resource" : "Ouvrir la ressource";
      lien.addEventListener("click", ouvrir);
      actions.appendChild(lien);
    }

    // --- Partage : copier le lien, et menu de partage du navigateur s'il existe ---
    const feedback = document.createElement("span");
    feedback.className = "fiche__feedback";
    feedback.setAttribute("role", "status");

    const boutonCopier = document.createElement("button");
    boutonCopier.type = "button";
    boutonCopier.className = "btn btn--ghost";
    boutonCopier.textContent = en ? "Copy link" : "Copier le lien";
    boutonCopier.addEventListener("click", function () {
      copierTexte_(lienDeFiche_(r)).then(function () {
        feedback.textContent = en ? "Link copied ✓" : "Lien copié ✓";
      }).catch(function () {
        feedback.textContent = en ? "Copy failed: copy the address bar instead." : "Copie impossible : copiez l'adresse du navigateur.";
      });
      setTimeout(function () { feedback.textContent = ""; }, 3000);
    });
    actions.appendChild(boutonCopier);

    if (typeof navigator.share === "function") {
      const boutonPartager = document.createElement("button");
      boutonPartager.type = "button";
      boutonPartager.className = "btn btn--ghost";
      boutonPartager.textContent = en ? "Share…" : "Partager…";
      boutonPartager.addEventListener("click", function () {
        navigator.share({ title: r.titre || "", url: lienDeFiche_(r) }).catch(function () { /* partage annulé */ });
      });
      actions.appendChild(boutonPartager);
    }
    actions.appendChild(feedback);
    conteneur.appendChild(actions);

    // --- Thèmes : icône + texte, couleur du niveau ---
    const themes = decouperListe_(r.theme);
    if (themes.length) {
      const liste = document.createElement("div");
      liste.className = "fiche__liste";
      themes.forEach(function (theme) {
        const ligne = trouverLigneStructure_(theme);
        const icone = ligne && ligne.icone ? ligne.icone : "default-icon";
        const classeCouleur = ligne ? classeNiveau_(ligne.niveau) : "bg-niveau-all";
        const nom = (en && ligne && ligne.topic) ? ligne.topic : theme;
        const b = creerBoutonFiltreFiche_("theme", theme, "fiche__tag--theme " + classeCouleur);
        b.innerHTML = '<svg class="badge-icone" width="16" height="16" aria-hidden="true"><use href="#' + icone + '"></use></svg>';
        const span = document.createElement("span");
        span.textContent = nom;
        b.appendChild(span);
        liste.appendChild(b);
      });
      ajouterSectionFiche_(conteneur, "Thèmes", "Themes", liste);
    }

    // --- Types ---
    const typesFr = decouperListe_(r.type_fr);
    const typesEn = decouperListe_(r.type_en);
    if (typesFr.length) {
      const liste = document.createElement("div");
      liste.className = "fiche__liste";
      typesFr.forEach(function (typeFr, i) {
        const b = creerBoutonFiltreFiche_("type", typeFr, "fiche__tag--type");
        b.textContent = en ? (typesEn[i] || typeFr) : typeFr;
        liste.appendChild(b);
      });
      ajouterSectionFiche_(conteneur, "Type de document", "Document type", liste);
    }

    // --- Langues ---
    const langues = decouperListe_(r.langue);
    if (langues.length) {
      const liste = document.createElement("div");
      liste.className = "fiche__liste";
      langues.forEach(function (code) {
        const ligne = referentielLangues.find(function (l) { return l.code === code; });
        const nom = ligne && ligne.nom ? ligne.nom.charAt(0).toUpperCase() + ligne.nom.slice(1) : "";
        const b = creerBoutonFiltreFiche_("langue", code, "fiche__tag--langue");
        b.textContent = (!en && nom) ? code + " – " + nom : code;
        liste.appendChild(b);
      });
      ajouterSectionFiche_(conteneur, "Langue", "Language", liste);
    }

    // --- Concepts transversaux (liste) ---
    const concepts = decouperListe_(r.concepts_transversaux);
    if (concepts.length) {
      const ul = document.createElement("ul");
      ul.className = "fiche__ul";
      concepts.forEach(function (conceptFr) {
        const ligne = referentielConcepts.find(function (c) { return c.concept_fr === conceptFr; });
        const li = document.createElement("li");
        const b = creerBoutonFiltreFiche_("concept", conceptFr, "fiche__tag--texte");
        b.textContent = en ? ((ligne && ligne.concept_en) || conceptFr) : conceptFr;
        li.appendChild(b);
        ul.appendChild(li);
      });
      ajouterSectionFiche_(conteneur, "Concepts transversaux", "Cross-cutting concepts", ul);
    }

    // --- Mots-clés (liste, dans la langue active) ---
    const mots = decouperListe_(en ? r.keywords : r.mots_cles);
    if (mots.length) {
      const ul = document.createElement("ul");
      ul.className = "fiche__ul fiche__ul--mots";
      mots.forEach(function (mot) {
        const li = document.createElement("li");
        const b = creerBoutonFiltreFiche_("motCle", mot, "fiche__tag--texte");
        b.textContent = mot;
        li.appendChild(b);
        ul.appendChild(li);
      });
      ajouterSectionFiche_(conteneur, "Mots-clés", "Keywords", ul);
    }

    // --- Auteur et établissement ---
    const auteur = String(r.propose_par || "").trim();
    const etab = String(r.etablissement || "").trim();
    if (auteur || etab) {
      const liste = document.createElement("div");
      liste.className = "fiche__liste";
      if (auteur) {
        const b = creerBoutonFiltreFiche_("auteur", auteur, "fiche__tag--texte");
        b.textContent = auteur;
        liste.appendChild(b);
      }
      if (etab) {
        const b = creerBoutonFiltreFiche_("etablissement", etab, "fiche__tag--texte");
        b.textContent = etab;
        liste.appendChild(b);
      }
      ajouterSectionFiche_(conteneur, "Proposé par", "Proposed by", liste);
    }

    // --- Signaler un problème ---
    const signaler = document.createElement("button");
    signaler.type = "button";
    signaler.className = "card__report-btn btn-open-report fiche__signaler";
    signaler.dataset.id = String(r.id);
    signaler.textContent = en ? "Report a problem" : "Signaler un problème";
    conteneur.appendChild(signaler);
  }

  function ouvrirFiche_(id, sansHistorique) {
    const r = trouverRessourceParId_(id);
    if (!r) return;
    ficheCouranteId = r.id;
    construireFiche_(r);
    openModal(modalFiche);
    modalFiche.querySelector(".modal").scrollTop = 0;
    if (sansHistorique) return;
    const params = new URLSearchParams(window.location.search);
    params.set("fiche", String(r.id));
    // une étape d'historique par fiche ouverte (« Précédent » la referme)
    history.pushState({ fiche: String(r.id) }, "", "?" + params.toString());
  }

  /** Adresse partageable d'une fiche : le site, la fiche et la langue (sans les filtres). */
  function lienDeFiche_(r) {
    const u = new URL(window.location.href);
    u.search = "?fiche=" + encodeURIComponent(r.id) + "&lang=" + langueCourante_();
    u.hash = "";
    return u.toString();
  }

  function copierTexte_(texte) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(texte);
    return new Promise(function (resolve, reject) {
      const zone = document.createElement("textarea");
      zone.value = texte;
      zone.style.position = "fixed";
      zone.style.opacity = "0";
      document.body.appendChild(zone);
      zone.select();
      try { if (document.execCommand("copy")) resolve(); else reject(new Error("copie impossible")); }
      catch (e) { reject(e); }
      finally { document.body.removeChild(zone); }
    });
  }

  /** Reconstruit la fiche ouverte (changement de langue). */
  function reconstruireFicheOuverte_() {
    const r = trouverRessourceParId_(ficheCouranteId);
    if (r) construireFiche_(r);
  }

  /** Indique dans la fenêtre de signalement de quelle ressource il s'agit. */
  function afficherRessourceSignalee_(id) {
    const p = document.getElementById("report-ressource");
    const r = id ? trouverRessourceParId_(id) : null;
    if (!r) { p.hidden = true; p.textContent = ""; return; }
    p.textContent = langueCourante_() === "EN"
      ? "Resource concerned: " + r.titre + " (no. " + r.id + ")"
      : "Ressource concernée : " + r.titre + " (n° " + r.id + ")";
    p.hidden = false;
  }

  chargerDonnees();
})();
