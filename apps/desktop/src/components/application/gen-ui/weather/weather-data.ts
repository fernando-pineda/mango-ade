import type { WeatherCondition } from "./weather-icons";
import type { WeatherSkyCondition } from "./weather-sky";

/** One day of the week ahead. */
export interface WeatherDay {
  /** Short name, as the tile shows it: Mon, Tue. */
  day: string;
  /** For the tile's accessible name: Monday, Tuesday. */
  name: string;
  condition: WeatherCondition;
  high: number;
  low: number;
}

/** One reading of today's timeline, every three hours from midnight. */
export interface WeatherHour {
  /** 0 to 24. */
  hour: number;
  /** °C. */
  temperature: number;
  /** Chance of rain, 0 to 100. */
  precipitation: number;
  /** km/h. */
  wind: number;
}

export interface WeatherForecast {
  /** The sky drawn behind the card, for the weather now. */
  sky: WeatherSkyCondition;
  place: string;
  /** When the reading was taken, as the card shows it: Monday 15:32. */
  time: string;
  /** Now, °C. */
  temperature: number;
  /** A few words on the sky now: Mostly sunny. */
  summary: string;
  high: number;
  low: number;
  /** Chance of rain now, 0 to 100. */
  precipitation: number;
  /** Relative humidity, 0 to 100. */
  humidity: number;
  /** km/h. */
  wind: number;
  days: WeatherDay[];
  hours: WeatherHour[];
}

/** London, the week of the demo question; the readings are illustrative. */
export const LONDON_WEEK: WeatherForecast = {
  sky: "sunny",
  place: "London, Leicester Square",
  time: "Monday 15:32",
  temperature: 21,
  summary: "Mostly sunny",
  high: 23,
  low: 18,
  precipitation: 0,
  humidity: 59,
  wind: 9,
  days: [
    { day: "Mon", name: "Monday", condition: "partly-cloudy", high: 22, low: 14 },
    { day: "Tue", name: "Tuesday", condition: "rain", high: 13, low: 9 },
    { day: "Wed", name: "Wednesday", condition: "partly-cloudy", high: 24, low: 11 },
    { day: "Thu", name: "Thursday", condition: "rain", high: 16, low: 14 },
    { day: "Fri", name: "Friday", condition: "sunny", high: 23, low: 16 },
    { day: "Sat", name: "Saturday", condition: "rain", high: 13, low: 12 },
    { day: "Sun", name: "Sunday", condition: "rain", high: 17, low: 15 },
  ],
  hours: [
    { hour: 0, temperature: 17, precipitation: 10, wind: 6 },
    { hour: 3, temperature: 19.5, precipitation: 15, wind: 5 },
    { hour: 6, temperature: 18.6, precipitation: 20, wind: 7 },
    { hour: 9, temperature: 23.1, precipitation: 5, wind: 11 },
    { hour: 12, temperature: 20.8, precipitation: 0, wind: 14 },
    { hour: 15, temperature: 17.8, precipitation: 0, wind: 9 },
    { hour: 18, temperature: 20.4, precipitation: 5, wind: 8 },
    { hour: 21, temperature: 17.8, precipitation: 25, wind: 10 },
    { hour: 24, temperature: 20.8, precipitation: 35, wind: 12 },
  ],
};

/** Edinburgh under grey cloud, for the cloudy sky. */
export const EDINBURGH_WEEK: WeatherForecast = {
  sky: "cloudy",
  place: "Edinburgh, Old Town",
  time: "Tuesday 11:20",
  temperature: 14,
  summary: "Cloudy",
  high: 16,
  low: 9,
  precipitation: 20,
  humidity: 78,
  wind: 18,
  days: [
    { day: "Tue", name: "Tuesday", condition: "cloudy", high: 16, low: 9 },
    { day: "Wed", name: "Wednesday", condition: "rain", high: 13, low: 8 },
    { day: "Thu", name: "Thursday", condition: "cloudy", high: 15, low: 9 },
    { day: "Fri", name: "Friday", condition: "partly-cloudy", high: 17, low: 10 },
    { day: "Sat", name: "Saturday", condition: "cloudy", high: 16, low: 11 },
    { day: "Sun", name: "Sunday", condition: "rain", high: 12, low: 8 },
    { day: "Mon", name: "Monday", condition: "partly-cloudy", high: 15, low: 9 },
  ],
  hours: [
    { hour: 0, temperature: 10, precipitation: 15, wind: 14 },
    { hour: 3, temperature: 9.5, precipitation: 20, wind: 13 },
    { hour: 6, temperature: 9.8, precipitation: 25, wind: 15 },
    { hour: 9, temperature: 12.4, precipitation: 20, wind: 18 },
    { hour: 12, temperature: 14.6, precipitation: 15, wind: 21 },
    { hour: 15, temperature: 15.8, precipitation: 10, wind: 19 },
    { hour: 18, temperature: 14.2, precipitation: 20, wind: 17 },
    { hour: 21, temperature: 12.1, precipitation: 30, wind: 15 },
    { hour: 24, temperature: 10.8, precipitation: 25, wind: 14 },
  ],
};

/** A wet week in Manchester, for the rain sky. */
export const MANCHESTER_WEEK: WeatherForecast = {
  sky: "rain",
  place: "Manchester, Northern Quarter",
  time: "Thursday 14:05",
  temperature: 11,
  summary: "Rain",
  high: 13,
  low: 8,
  precipitation: 90,
  humidity: 88,
  wind: 22,
  days: [
    { day: "Thu", name: "Thursday", condition: "rain", high: 13, low: 8 },
    { day: "Fri", name: "Friday", condition: "rain", high: 12, low: 7 },
    { day: "Sat", name: "Saturday", condition: "cloudy", high: 14, low: 8 },
    { day: "Sun", name: "Sunday", condition: "partly-cloudy", high: 15, low: 9 },
    { day: "Mon", name: "Monday", condition: "rain", high: 12, low: 8 },
    { day: "Tue", name: "Tuesday", condition: "storm", high: 13, low: 9 },
    { day: "Wed", name: "Wednesday", condition: "cloudy", high: 14, low: 8 },
  ],
  hours: [
    { hour: 0, temperature: 8.6, precipitation: 60, wind: 16 },
    { hour: 3, temperature: 8.2, precipitation: 70, wind: 18 },
    { hour: 6, temperature: 8.4, precipitation: 80, wind: 20 },
    { hour: 9, temperature: 9.8, precipitation: 85, wind: 22 },
    { hour: 12, temperature: 11.2, precipitation: 90, wind: 24 },
    { hour: 15, temperature: 11.6, precipitation: 95, wind: 22 },
    { hour: 18, temperature: 10.4, precipitation: 85, wind: 20 },
    { hour: 21, temperature: 9.6, precipitation: 70, wind: 18 },
    { hour: 24, temperature: 9.1, precipitation: 65, wind: 17 },
  ],
};

/** A snowy weekend in Oslo, for the snow sky. */
export const OSLO_WEEK: WeatherForecast = {
  sky: "snow",
  place: "Oslo, Grünerløkka",
  time: "Saturday 10:40",
  temperature: -2,
  summary: "Snow",
  high: 0,
  low: -6,
  precipitation: 80,
  humidity: 86,
  wind: 12,
  days: [
    { day: "Sat", name: "Saturday", condition: "snow", high: 0, low: -6 },
    { day: "Sun", name: "Sunday", condition: "snow", high: -1, low: -7 },
    { day: "Mon", name: "Monday", condition: "cloudy", high: -2, low: -8 },
    { day: "Tue", name: "Tuesday", condition: "partly-cloudy", high: -1, low: -9 },
    { day: "Wed", name: "Wednesday", condition: "sunny", high: 1, low: -7 },
    { day: "Thu", name: "Thursday", condition: "cloudy", high: 2, low: -4 },
    { day: "Fri", name: "Friday", condition: "snow", high: 0, low: -5 },
  ],
  hours: [
    { hour: 0, temperature: -5, precipitation: 40, wind: 8 },
    { hour: 3, temperature: -5.6, precipitation: 55, wind: 9 },
    { hour: 6, temperature: -5.2, precipitation: 70, wind: 10 },
    { hour: 9, temperature: -3.4, precipitation: 80, wind: 12 },
    { hour: 12, temperature: -1.6, precipitation: 85, wind: 14 },
    { hour: 15, temperature: -1.2, precipitation: 75, wind: 13 },
    { hour: 18, temperature: -2.8, precipitation: 60, wind: 11 },
    { hour: 21, temperature: -3.9, precipitation: 45, wind: 9 },
    { hour: 24, temperature: -4.4, precipitation: 40, wind: 8 },
  ],
};

/** Afternoon thunderstorms in Miami, for the storm sky. */
export const MIAMI_WEEK: WeatherForecast = {
  sky: "storm",
  place: "Miami, South Beach",
  time: "Wednesday 16:50",
  temperature: 27,
  summary: "Thunderstorms",
  high: 31,
  low: 25,
  precipitation: 85,
  humidity: 84,
  wind: 28,
  days: [
    { day: "Wed", name: "Wednesday", condition: "storm", high: 31, low: 25 },
    { day: "Thu", name: "Thursday", condition: "storm", high: 30, low: 25 },
    { day: "Fri", name: "Friday", condition: "partly-cloudy", high: 32, low: 26 },
    { day: "Sat", name: "Saturday", condition: "sunny", high: 32, low: 26 },
    { day: "Sun", name: "Sunday", condition: "partly-cloudy", high: 31, low: 26 },
    { day: "Mon", name: "Monday", condition: "storm", high: 30, low: 25 },
    { day: "Tue", name: "Tuesday", condition: "rain", high: 29, low: 25 },
  ],
  hours: [
    { hour: 0, temperature: 25.6, precipitation: 10, wind: 10 },
    { hour: 3, temperature: 25.2, precipitation: 10, wind: 9 },
    { hour: 6, temperature: 25.4, precipitation: 15, wind: 11 },
    { hour: 9, temperature: 28.4, precipitation: 25, wind: 15 },
    { hour: 12, temperature: 30.8, precipitation: 55, wind: 22 },
    { hour: 15, temperature: 29.2, precipitation: 85, wind: 28 },
    { hour: 18, temperature: 26.8, precipitation: 70, wind: 24 },
    { hour: 21, temperature: 26, precipitation: 35, wind: 16 },
    { hour: 24, temperature: 25.7, precipitation: 20, wind: 12 },
  ],
};

/** Morning fog in San Francisco, for the fog sky. */
export const SAN_FRANCISCO_WEEK: WeatherForecast = {
  sky: "fog",
  place: "San Francisco, Embarcadero",
  time: "Monday 08:15",
  temperature: 13,
  summary: "Fog",
  high: 17,
  low: 11,
  precipitation: 10,
  humidity: 92,
  wind: 14,
  days: [
    { day: "Mon", name: "Monday", condition: "fog", high: 17, low: 11 },
    { day: "Tue", name: "Tuesday", condition: "fog", high: 16, low: 11 },
    { day: "Wed", name: "Wednesday", condition: "partly-cloudy", high: 19, low: 12 },
    { day: "Thu", name: "Thursday", condition: "sunny", high: 21, low: 12 },
    { day: "Fri", name: "Friday", condition: "partly-cloudy", high: 19, low: 12 },
    { day: "Sat", name: "Saturday", condition: "fog", high: 17, low: 11 },
    { day: "Sun", name: "Sunday", condition: "cloudy", high: 18, low: 12 },
  ],
  hours: [
    { hour: 0, temperature: 11.4, precipitation: 10, wind: 8 },
    { hour: 3, temperature: 11.1, precipitation: 10, wind: 7 },
    { hour: 6, temperature: 11, precipitation: 10, wind: 8 },
    { hour: 9, temperature: 12.8, precipitation: 5, wind: 11 },
    { hour: 12, temperature: 15.6, precipitation: 0, wind: 16 },
    { hour: 15, temperature: 16.9, precipitation: 0, wind: 19 },
    { hour: 18, temperature: 15.2, precipitation: 5, wind: 17 },
    { hour: 21, temperature: 13.4, precipitation: 10, wind: 12 },
    { hour: 24, temperature: 12.2, precipitation: 10, wind: 9 },
  ],
};

export const WEATHER_QUESTION = "how's the weather in london this week?";

export const WEATHER_ANSWER =
  "London's week starts bright: Monday is mostly sunny and Wednesday peaks at 24°. Showers roll in on Tuesday and Thursday, Friday is the one clear day, and the weekend turns wet again, so pack an umbrella for Saturday and Sunday.";

/** A question and answer for each sky: the chat around each forecast. */
export const WEATHER_CHATS: Record<WeatherSkyCondition, { question: string; answer: string; forecast: WeatherForecast }> = {
  sunny: { question: WEATHER_QUESTION, answer: WEATHER_ANSWER, forecast: LONDON_WEEK },
  cloudy: {
    question: "what's the weather like in edinburgh this week?",
    answer:
      "Grey but mostly dry: cloud sits over the city most days, with highs of 15° to 17°. Wednesday and Sunday bring rain, and Friday has the best chance of sun, so save the walk up Arthur's Seat for then.",
    forecast: EDINBURGH_WEEK,
  },
  rain: {
    question: "is it going to rain in manchester this week?",
    answer:
      "Yes, most of it. Today and tomorrow are wet all day, with the heaviest rain this afternoon, and Tuesday could bring thunder. The weekend is your window: Saturday dries out and Sunday turns bright with highs of 15°.",
    forecast: MANCHESTER_WEEK,
  },
  snow: {
    question: "will it snow in oslo this weekend?",
    answer:
      "It's snowing now and won't stop before Sunday night, with highs just under freezing. Monday clears to cold and grey, and Wednesday is the sunniest day if you want the fjord walk with fresh snow.",
    forecast: OSLO_WEEK,
  },
  storm: {
    question: "what's miami weather looking like this week?",
    answer:
      "Stormy to start: thunderstorms roll in this afternoon and again tomorrow, mostly between 2 and 6 pm, with gusts near 30 km/h. Friday and Saturday are the beach days, hot and mostly sunny at 32°, before storms return on Monday.",
    forecast: MIAMI_WEEK,
  },
  fog: {
    question: "is it foggy in san francisco this week?",
    answer:
      "Mornings, yes: fog sits over the bay until about 11 today and tomorrow, then burns off to highs of 16° to 17°. Wednesday and Thursday are clear and warmest, with 21° on Thursday, and the fog is back for the weekend.",
    forecast: SAN_FRANCISCO_WEEK,
  },
};
