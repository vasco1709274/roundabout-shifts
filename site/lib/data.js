// Fictional demonstration data. All teams and people are invented.
export const PRODUCTION_BASE = "https://vasco1709274.github.io/roundabout-shifts/";

export const DEFAULT_PROFILE = {
  id: "you",
  name: "You",
  role: "care",
  shift: "mon-early",
  accepts: ["wed-late", "fri-early", "sat-late", "mon-night"],
  fixed: ["tue-early"],
  team: "Your team",
  note: "Parent-teacher meeting",
};

const p = (id, name, role, shift, accepts, fixed = []) => ({ id, name, role, shift, accepts, fixed });

export const TEAMS = [
  {
    id: "hilltop",
    name: "Hilltop Care Home",
    short: "Hilltop",
    color: "#c65d3b",
    description: "Residential care team covering early, late and night shifts.",
    offers: [
      p("ana", "Ana", "care", "wed-late", ["thu-early", "thu-late"]),
      p("carla", "Carla", "cook", "wed-early", ["mon-early"]),
      p("diego", "Diego", "care", "mon-night", ["mon-early"]),
      p("lucia", "Lúcia", "driver", "tue-late", ["wed-early"]),
    ],
  },
  {
    id: "riverside",
    name: "Riverside Day Centre",
    short: "Riverside",
    color: "#356f9e",
    description: "Day centre team with care, transport and kitchen shifts.",
    offers: [
      p("bruno", "Bruno", "care", "thu-early", ["mon-early", "fri-late"]),
      p("eva", "Eva", "care", "fri-early", ["sat-early"]),
      p("nuno", "Nuno", "care", "thu-late", ["sun-early"]),
      p("sofia", "Sofia", "cook", "fri-late", ["wed-early"]),
    ],
  },
  {
    id: "westbridge",
    name: "Westbridge Home Care",
    short: "Westbridge",
    color: "#7b5a9e",
    description: "Home-care team visiting people across the district.",
    offers: [
      p("ines", "Inês", "care", "sat-early", ["mon-early"]),
      p("rui", "Rui", "care", "sun-early", ["mon-early"]),
      p("marta", "Marta", "driver", "wed-early", ["tue-late"]),
      p("pedro", "Pedro", "care", "tue-late", ["fri-early"], ["wed-early"]),
    ],
  },
];
