---
title: "Relevés : un titulaire écarté se voit, et un changement de titulaire se valide"
date: 2026-11-30
created: 2026-11-30T12:05+01:00
lots: [L202]
captures:
  - { file: captures/2026-11-30-titulaire-a-verifier-releve.png, alt: "Page du relevé de mars 2026 : sous le titre, un encadré orange « Titulaire à vérifier » dit « Le relevé indique « MME CLAIRE MARTIN », qui n’est pas le titulaire de tes relevés précédents : « ALEX DEMO » est affiché à la place », avec les boutons « Valider le nouveau titulaire » et « Garder le titulaire affiché »." }
  - { file: captures/2026-11-30-titulaire-a-verifier-historique.png, alt: "Historique sur téléphone : les lignes de mars et de février 2026 portent la mention orange « titulaire à vérifier » sous le nom de la banque ; janvier n’en a pas." }
  - { file: captures/2026-11-30-titulaire-valide.png, alt: "Page du relevé de mars 2026 après validation : le sous-titre dit « 24 transactions · MME CLAIRE MARTIN » et un encadré vert confirme « « MME CLAIRE MARTIN » est enregistré comme titulaire (1 relevé) »." }
---
Quand le nom du titulaire lu sur un relevé est écarté — parce qu'il ressemble à une adresse ou à un organisme, ou parce qu'il n'est pas le titulaire de tes relevés précédents — l'application le dit maintenant. La page du relevé affiche un encadré « Titulaire à vérifier » avec le nom lu et celui affiché à la place, et la ligne du mois porte la mention « titulaire à vérifier » dans l'Historique.

Tu choisis : « Valider le nouveau titulaire » (ou « C'est bien le titulaire » pour un nom pris à tort pour une adresse) enregistre le nom lu ; les autres relevés en attente au même nom sont validés avec lui, et les relevés suivants sont comparés à ce nouveau titulaire. « Garder le titulaire affiché » (ou « Laisser le titulaire inconnu ») retire l'encadré, et tu peux revenir sur ce choix.

Le contrôle se trompe aussi moins souvent : un vrai nom qui contient un mot d'adresse (« Pierre de la Place », « Jean Quai », « José Sá ») n'est plus écarté, et une autre personne qui partage seulement le prénom ou le nom du titulaire (« Jean Martin » face à « Jean Dupont ») n'est plus prise pour lui. Un titulaire inconnu s'affiche « Titulaire inconnu » au lieu de « Unknown ».
