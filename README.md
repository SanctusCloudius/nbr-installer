# NBR Installer

Installe **Naruto Blazing Revival** sur un iPhone depuis un Mac (DMG) ou un PC Windows (EXE).
Basé sur [iloader](https://github.com/nab138/iloader) de nab138 (licence MIT, voir `LICENSE` et `LICENSE-BRANDING`).

## Utilisation

1. Windows uniquement : installer [iTunes](https://apple.co/ms) pour les pilotes Apple.
2. Brancher l'iPhone en USB, le déverrouiller et accepter « Se fier ».
3. Se connecter avec son identifiant Apple et sélectionner l'iPhone.
4. Cliquer sur « Installer le jeu ».

Avec un compte Apple gratuit, il faut réinstaller le jeu avant 7 jours, avec le même identifiant Apple et sans le supprimer.

## Publier une nouvelle version du jeu

Mettre à jour la page `https://cdn.nbrevival.uk/client/beta/` avec un lien `href="...NBRC<version>.ipa"`.
L'installeur prend la version la plus élevée. Il n'a pas besoin d'être recompilé.
L'adresse est définie dans `src-tauri/src/game.rs`.

## Compiler

Chaque push lance GitHub Actions (`.github/workflows/build.yml`), qui produit le DMG et l'EXE dans « Artifacts ».

En local, il faut Rust, Bun et, sous Windows, les Build Tools Visual Studio, Perl et Make :

    bun install
    bun run tauri build

## Activer les mises à jour automatiques

Elles sont désactivées tant qu'aucun dépôt ni aucune clé n'est configuré.

1. Créer une clé : `bun run tauri signer generate -w <fichier>`. La sauvegarder hors du dépôt : sans elle, plus aucune mise à jour n'est possible.
2. Ajouter les secrets GitHub `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Dans `src-tauri/tauri.conf.json`, mettre la clé publique dans `plugins.updater.pubkey`, l'adresse
   `https://github.com/<compte>/<dépôt>/releases/latest/download/latest.json` dans `endpoints`,
   et `createUpdaterArtifacts` à `true`.
4. Publier une release GitHub.
