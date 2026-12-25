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

## Publier une nouvelle version de l'installeur

1. Changer le numéro de version dans `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` et `src-tauri/Cargo.lock`.
2. Publier une release GitHub avec le tag `v<version>`. GitHub Actions y ajoute l'EXE, le DMG et `latest.json`.

Les apps installées depuis une release proposent alors la mise à jour. Les versions compilées à chaque push ne la cherchent pas.

Chaque mise à jour est signée avec la clé du secret GitHub `TAURI_SIGNING_PRIVATE_KEY`. La garder aussi hors du dépôt :
sans elle, les apps déjà installées ne peuvent plus se mettre à jour.
