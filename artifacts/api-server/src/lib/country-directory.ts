
export type CountryDirectoryEntry = {
  code: string;
  name: string;
  officialName: string;
  region: string;
  subregion: string;
  flagUrl: string;
  population: number;
};

const COUNTRIES_URL =
  "https://api.first.org/data/v1/countries?limit=1000";

const POPULATION_URL =
  "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&per_page=1000";

let directoryPromise: Promise<CountryDirectoryEntry[]> | null = null;

type WorldBankPopulation = {
  country?: { id?: string };
  value?: number | null;
};


async function fetchPopulationByCountry(): Promise<Map<string, number>> {
  const response = await fetch(POPULATION_URL);

  console.log(`[countries] World Bank HTTP status: ${response.status}`);

  if (!response.ok) {
    throw new Error(
      `World Bank population request failed with status ${response.status}.`,
    );
  }

  const payload = (await response.json()) as [
    unknown,
    WorldBankPopulation[] | null,
  ];

  console.log(
    `[countries] World Bank records received: ${payload[1]?.length ?? 0}`,
  );

  const populations = new Map<string, number>();

  for (const item of payload[1] ?? []) {
    const code = item.country?.id?.toUpperCase();
    const population = item.value;

    if (
      code &&
      typeof population === "number" &&
      Number.isFinite(population) &&
      population > 0
    ) {
      populations.set(code, population);
    }
  }

  console.log(
    `[countries] Population entries: ${populations.size}; AF=${populations.get("AF") ?? 0}; AL=${populations.get("AL") ?? 0}; GB=${populations.get("GB") ?? 0}; US=${populations.get("US") ?? 0}`,
  );

  return populations;
}


async function fetchCountryDirectory(): Promise<CountryDirectoryEntry[]> {
  const [response, populationResult] = await Promise.all([
    fetch(COUNTRIES_URL),
    fetchPopulationByCountry().then(
      (populations) => ({ populations, error: null as unknown }),
      (error: unknown) => ({
        populations: new Map<string, number>(),
        error,
      }),
    ),
  ]);

  if (!response.ok) {
    throw new Error(
      `Country directory request failed with status ${response.status}.`,
    );
  }

  if (populationResult.error) {
    console.warn(
      "[countries] World Bank population data unavailable:",
      populationResult.error,
    );
  }

  const payload = (await response.json()) as {
    data?: Record<
      string,
      {
        country?: string;
        region?: string;
      }
    >;
  };

  return Object.entries(payload.data ?? {})
    .filter(([, country]) => country.country)
    .map(([code, country]) => {
      const normalizedCode = code.toUpperCase();

      return {
        code: normalizedCode,
        name: country.country ?? "",
        officialName: country.country ?? "",
        region: country.region ?? "World",
        subregion: "",
        flagUrl: `https://flagcdn.com/w80/${code.toLowerCase()}.png`,
        population:
          populationResult.populations.get(normalizedCode) ?? 0,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCountryDirectory(): Promise<CountryDirectoryEntry[]> {
  if (!directoryPromise) {
    directoryPromise = fetchCountryDirectory().catch((error) => {
      directoryPromise = null;
      throw error;
    });
  }

  return directoryPromise;
}

export async function getCountryCodeByName(
  countryName: string,
): Promise<string | null> {
  const normalizedName = countryName.trim().toLocaleLowerCase();

  if (!normalizedName) {
    return null;
  }

  const countries = await getCountryDirectory();

  const country = countries.find(
    (entry) => entry.name.trim().toLocaleLowerCase() === normalizedName,
  );

  return country?.code ?? null;
}
