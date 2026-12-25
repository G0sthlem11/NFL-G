// Joueurs étrangers ou à double nationalité : identifiant nflverse -> pays (flags/<pays>.svg).
// Tout autre joueur a le drapeau américain. Liste relue à la main ; règles et
// sources dans le README (« Drapeaux des joueurs »).
const FUT_FLAGS = {
  // Afrique du Sud
  "00-0041110": "za", // Jordan van den Berg
  // Allemagne
  "00-0039931": "de", // Julius Welschof
  "00-0038729": "de", // Kilian Zierer
  "00-0038426": "de", // Lorenz Metz
  "00-0041472": "de", // Marlin Klein
  // Australie
  "00-0041581": "au", // Brett Thorson
  "00-0033729": "au", // Cameron Johnston
  "00-0038118": "au", // Daniel Faalele
  "00-0041560": "au", // Jack Bouwmeester
  "00-0040223": "au", // Jeremy Crawshaw
  "00-0034429": "au", // Jordan Mailata
  "00-0040762": "au", // Laki Tasi
  "00-0034160": "au", // Michael Dickson
  "00-0034941": "au", // Mitch Wishnowsky
  "00-0039231": "au", // Patrick Murtagh
  "00-0039936": "au", // Thomas Yassmin
  "00-0039745": "au", // Tory Taylor
  // Autriche
  "00-0037757": "at", // Bernhard Raimann
  "00-0040765": "at", // Valentin Senn
  // Belize
  "00-0031957": "bz", // Rakeem Nunez-Roches
  // Brésil
  "00-0031203": "br", // Cairo Santos
  // Cameroun
  "00-0038116": "cm", // Arnold Ebiketie
  "00-0039637": "cm", // Maema Njongmeta
  // Canada
  "00-0041544": "ca", // Akheem Mesidor
  "00-0036603": "ca", // Alaric Jackson
  "00-0041138": "ca", // Albert Reese
  "00-0031898": "ca", // Alex Singleton
  "00-0036625": "ca", // Benjamin St-Juste
  "00-0038597": "ca", // Chase Brown
  "00-0036555": "ca", // Chuba Hubbard
  "00-0037320": "ca", // Deane Leonard
  "00-0040170": "ca", // Elic Ayomanor
  "00-0039808": "ca", // Isaiah Adams
  "00-0038728": "ca", // Jared Wayne
  "00-0037330": "ca", // Jesse Luketa
  "00-0036998": "ca", // Jevon Holland
  "00-0037614": "ca", // John Metchie III
  "00-0036988": "ca", // Josh Palmer
  "00-0040589": "ca", // Kurtis Rourke
  "00-0039624": "ca", // Kyle Hergel
  "00-0041105": "ca", // Logan Taylor
  "00-0039048": "ca", // Matthew Bergeron
  "00-0035933": "ca", // Michael Hoecht
  "00-0034760": "ca", // Nathan Shepherd
  "00-0036366": "ca", // Neville Gallimore
  "00-0041014": "ca", // Niklas Henning
  "00-0037031": "ca", // Nikola Kalinic
  "00-0041136": "ca", // Rene Konga
  "00-0039002": "ca", // Sydney Brown
  "00-0038505": "ca", // Tavius Robinson
  "00-0039459": "ca", // Theo Benedet
  "00-0039847": "ca", // Theo Johnson
  "00-0041404": "ca", // Wesley Bailey
  // Danemark
  "00-0035258": "dk", // Hjalte Froholdt
  // Égypte
  "00-0040761": "eg", // Ahmed Hassanein
  // France
  "00-0041579": "fr", // Seydou Traore
  // Gabon
  "00-0040864": "ga", // Jeffrey M'ba
  // Gambie
  "00-0038724": "gm", // Ali Gaye
  // Ghana
  "00-0038791": "gh", // Thomas Incoom
  // Grèce
  "00-0037192": "gr", // George Karlaftis
  // Haïti
  "00-0039346": "ht", // Junior Colson
  "00-0039898": "ht", // Mike Sainristil
  // Irlande
  "00-0039229": "ie", // Charlie Smyth
  "00-0037547": "ie", // Daniel Whelan
  // Italie
  "00-0036605": "it", // Max Pircher
  // Jamaïque
  "00-0041330": "jm", // Alan Herron
  "00-0040689": "jm", // Anthony Campbell
  "00-0031565": "jm", // Danielle Hunter
  "00-0032234": "jm", // Laken Tomlinson
  "00-0036392": "jm", // Matt Peart
  // Japon
  "00-0041582": "jp", // Kansei Matsuzawa
  // Kenya
  "00-0040926": "ke", // Joshua Weru
  // Lesotho
  "00-0040793": "ls", // Paschal Ekeji
  // Liberia
  "00-0036479": "lr", // Kwity Paye
  "00-0037602": "lr", // Sam Okuayinonu
  // Mexique
  "00-0036448": "mx", // Isaac Alarcon
  // Nigeria
  "00-0038144": "ng", // Adedayo Odeleye
  "00-0036716": "ng", // Amen Ogbongbemiga
  "00-0039176": "ng", // Basil Okoye
  "00-0040417": "ng", // Benjamin Chukwuma
  "00-0039174": "ng", // Chukwuebuka Godrick
  "00-0034768": "ng", // Chukwuma Okorafor
  "00-0039177": "ng", // David Agoha
  "00-0038142": "ng", // David Ojabo
  "00-0033051": "ng", // David Onyemata
  "00-0033073": "ng", // Emmanuel Ogbah
  "00-0037041": "ng", // Haggai Ndubuisi
  "00-0036902": "ng", // Joseph Ossai
  "00-0037431": "ng", // Kingsley Jonathan
  "00-0041482": "ng", // Max Iheanachor
  "00-0038412": "ng", // Moro Ojomo
  "00-0037440": "ng", // Obinna Eze
  "00-0040136": "ng", // Princely Umanmielen
  "00-0037040": "ng", // Roy Mbaeteka
  "00-0039733": "ng", // Ruke Orhorhoro
  "00-0033945": "ng", // Samson Ebukam
  "00-0041580": "ng", // Uar Bernard
  // Nouvelle-Zélande
  "00-0039299": "nz", // George Holani
  "00-0039932": "nz", // Laekin Vakalahi
  // Panama
  "00-0037549": "pa", // Darrell Baker Jr.
  // Pays-Bas
  "00-0035821": "nl", // Corliss Waitman
  "00-0038145": "nl", // Thomas Odukoya
  // Royaume-Uni
  "00-0039938": "gb", // David Olajiga
  "00-0033290": "gb", // Jermaine Eluemunor
  "00-0040763": "gb", // Mapalo Mwansa
  "00-0039930": "gb", // Travis Clayton
  // Samoa
  "00-0038782": "ws", // Eku Leota
  // Tonga
  "00-0039362": "to", // Giovanni Manu
  // Trinité-et-Tobago
  "00-0036260": "tt", // Javon Kinlaw
  // Venezuela
  "00-0040200": "ve", // Andy Borregales
  // Zimbabwe
  "00-0037587": "zw", // Nate Landman
  "00-0040004": "zw", // T.J. Maguranyanga
};
