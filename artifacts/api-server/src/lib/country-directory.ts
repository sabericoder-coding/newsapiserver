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

let directoryPromise: Promise<CountryDirectoryEntry[]> | null = null;

async function fetchCountryDirectory(): Promise<CountryDirectoryEntry[]> {
  const response = await fetch(COUNTRIES_URL);

  if (!response.ok) {
    throw new Error(
      `Country directory request failed with status ${response.status}.`,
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
    .map(([code, country]) => ({
      code: code.toUpperCase(),
      name: country.country ?? "",
      officialName: country.country ?? "",
      region: country.region ?? "World",
      subregion: "",
      flagUrl: `https://flagcdn.com/w80/${code.toLowerCase()}.png`,
      population: 0,
    }))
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
