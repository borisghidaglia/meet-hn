"use client";

import { useLocalStorage } from "@uidotdev/usehooks";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useActionState,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { addUser } from "@/app/_actions/addUser";
import { getCity } from "@/app/_actions/getCity";
import { getUser } from "@/app/_actions/getUser";
import { resolvePick } from "@/app/_actions/resolvePick";
import { DbUser, FormCity } from "@/app/_db/schema";
import { cn, debounce } from "@/app/_lib/utils";
import { CitySelector } from "@/components/CitySelector";
import { aboutLines } from "@/components/aboutText";
import { CopyToClipboardBtn } from "@/components/CopyToClipboardBtn";
import { useSetPickedPlace } from "@/components/PickedPlace";
import {
  SIGN_UP_FORM_KEY,
  SavedSignUpForm,
} from "@/components/signUpFormState";
import {
  getBareValue,
  getSavedValue,
  Social,
  supportedSocials,
} from "@/components/Socials";
import { SocialSelector } from "@/components/SocialSelector";
import { SubmitButton } from "@/components/SubmitButton";
import { TagSelector } from "@/components/TagSelector";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AboutBlock } from "@/components/parseAboutText";

const loadClientUser = () => import("@/app/_db/User.client");

// Cmd+V of a meet.hn block, with no field focused, fills the form
// (components/PasteBlock.tsx). Loaded after the form, off its first JS.
const PasteBlock = dynamic(() => import("@/components/PasteBlock"), {
  ssr: false,
});

type FormState = SavedSignUpForm & {
  selectedSocialsNamesToValue?: { [key in Social["name"]]?: string };
};

const initialState: FormState = {
  username: "",
  city: undefined,
  selectedSocialsNamesToValue: undefined,
  selectedTags: [],
};

export function SignUpForm() {
  const [isClient, setIsClient] = useState(false);
  useEffect(() => {
    setIsClient(true);
  }, []);
  return isClient ? <SignUpFormClient /> : <SignUpFormShell />;
}

function SignUpFormClient() {
  // User input related state
  const [localState, saveStateToLocalStorage] = useLocalStorage(
    SIGN_UP_FORM_KEY,
    initialState,
  );
  const [username, setUsername] = useState<FormState["username"]>(
    localState.username,
  );
  const [knowUser, setKnownUser] = useState<DbUser>();
  const [city, setCity] = useState<FormState["city"]>(localState.city);
  // A city page's "Live here? Join" (components/PlaceSignUp.tsx) opens the
  // form on /?place=<page id> for a new user, picked like any other place.
  // A user listed on another page moves from that page instead (components/
  // MoveHere.tsx).
  const searchParams = useSearchParams();
  const placeParam = searchParams.get("place");
  // The link users paste must point at the page they will land on, which is
  // not always the OSM object they clicked (it may join an existing page).
  const [isResolving, setIsResolving] = useState(Boolean(placeParam));
  // The map shows where the pick lands (components/PickedPlace.tsx).
  const setPickedPlace = useSetPickedPlace();
  // Only the latest pick's answer counts: an earlier one may land after it,
  // and none once the form is gone (the map belongs to the next page then).
  const latestPick = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      latestPick.current = undefined;
      setPickedPlace(null);
    },
    [setPickedPlace],
  );
  // A pick from the search keeps its place if the lookup fails (the server
  // resolves it again on submit). A ?place= link or a pasted block has no
  // place of its own until the lookup answers: on a failure the form shows no
  // place rather than the one saved before.
  const resolveAndShow = (pick: FormCity, { keepPick = false } = {}) => {
    const pickId = pick.pickId ?? pick.id;
    latestPick.current = pickId;
    return (
      resolvePick(pickId)
        .then((resolved) => {
          if (latestPick.current !== pickId) return;
          if (!resolved) {
            if (!keepPick) {
              setCity(undefined);
              setPickedPlace(null);
            }
            return;
          }
          setCity(resolved);
          // A page not created yet has no spot of its own: the pick's.
          setPickedPlace({
            ...resolved,
            lat: resolved.lat ?? pick.lat,
            lon: resolved.lon ?? pick.lon,
          });
        })
        .catch(() => {
          if (latestPick.current !== pickId || keepPick) return;
          setCity(undefined);
          setPickedPlace(null);
        })
        .finally(() => {
          if (latestPick.current === pickId) setIsResolving(false);
        })
    );
  };
  const handleCitySelect = (pick: FormCity) => {
    setCity(pick);
    setPickedPlace(pick);
    setIsResolving(true);
    void resolveAndShow(pick, { keepPick: true });
  };
  const onPlaceParam = useEffectEvent((placeId: string) => {
    void resolveAndShow({
      id: placeId,
      pickId: placeId,
      name: "",
      fullName: "",
      hackers: 0,
    });
  });
  useEffect(() => {
    if (placeParam) onPlaceParam(placeParam);
  }, [placeParam]);
  const [selectedSocialsNamesToValue, setSelectedSocialsNamesToValue] =
    useState<FormState["selectedSocialsNamesToValue"] | undefined>(
      localState.selectedSocialsNamesToValue,
    );
  const [selectedTags, setSelectedTags] = useState<FormState["selectedTags"]>(
    localState.selectedTags,
  );
  // Saved on the user's own changes only: a save that followed the stored
  // value (the setter changes with it) wrote this tab's older state over what
  // another tab, or a landing after a move, had just saved.
  const lastSaved = useRef<string | null>(null);
  const save = useEffectEvent((state: FormState) => {
    lastSaved.current = JSON.stringify(state);
    saveStateToLocalStorage(state);
  });
  useEffect(() => {
    save({ username, city, selectedSocialsNamesToValue, selectedTags });
  }, [username, city, selectedSocialsNamesToValue, selectedTags]);

  // Form action
  const [formState, formAction] = useActionState(
    addUser.bind(null, city),
    undefined,
  );

  const handleSocialChange = (name: Social["name"]) => {
    const newSelectedSocialsNameToValue = selectedSocialsNamesToValue ?? {};

    if (name in newSelectedSocialsNameToValue) {
      delete newSelectedSocialsNameToValue[name];
    } else {
      // at.hn is the only value that can be filled without user's input
      newSelectedSocialsNameToValue[name] =
        name === "at.hn" ? `${username}.at.hn` : "";
    }

    setSelectedSocialsNamesToValue({ ...newSelectedSocialsNameToValue });
  };

  // if selectedTag is selected already, we kick it from selectedTags
  // otherwise we add it
  const handleTagChange = (selectedTag: string) =>
    selectedTags.includes(selectedTag)
      ? setSelectedTags(selectedTags.filter((t) => t !== selectedTag))
      : setSelectedTags([...selectedTags, selectedTag]);

  // A pasted block (PasteBlock): the block's place (resolved as ?place= is),
  // socials and interests. The username stays as typed: the block doesn't
  // have it.
  const fillFromBlock = (block: AboutBlock) => {
    setIsResolving(true);
    void resolveAndShow({
      id: block.placeId,
      pickId: block.placeId,
      name: "",
      fullName: "",
      hackers: 0,
    });
    setSelectedSocialsNamesToValue(Object.fromEntries(block.socials));
    setSelectedTags(block.tags);
  };

  const handleAutofill = async () => {
    if (!knowUser) return;

    const knowUserCity = await getCity(knowUser?.cityId);
    setCity(knowUserCity);

    // Loaded on demand: it decodes the HN about with `he`, which is heavy.
    const { getClientUser } = await loadClientUser();
    const knowClientUser = getClientUser(knowUser);

    if (knowClientUser.socials) {
      const newSelectedSocialsNameToValue: FormState["selectedSocialsNamesToValue"] =
        {};
      for (const social of knowClientUser.socials) {
        newSelectedSocialsNameToValue[social.name] = social.value;
      }
      setSelectedSocialsNamesToValue(newSelectedSocialsNameToValue);
    }

    if (knowClientUser.tags) {
      setSelectedTags(knowClientUser.tags);
    }
  };

  const debouncedGetUser = useCallback(
    debounce(async (input: string) => {
      const user = await getUser(input);
      setKnownUser(user);
      if (user) void loadClientUser(); // warm it before the autofill click
    }, 300),
    [],
  );
  // Saved elsewhere (another tab, or a place page after a sign-up or a move:
  // components/PlaceSignUp.tsx): the form shows that instead.
  // By the stored string: useLocalStorage parses a new object each render.
  const stored = JSON.stringify(localState);
  const [usernameKey, setUsernameKey] = useState(0);
  useEffect(() => {
    if (stored === lastSaved.current) return;
    setCity(localState.city);
    setSelectedSocialsNamesToValue(localState.selectedSocialsNamesToValue);
    setSelectedTags(localState.selectedTags ?? []);
    if (localState.username !== username) {
      setUsername(localState.username);
      setUsernameKey((k) => k + 1); // the input is uncontrolled
    }
    // Looked up again even under the same username: after a move their
    // listing changed, and "Save" vs "Join" and the autofill read it.
    setKnownUser(undefined);
    if (localState.username) debouncedGetUser(localState.username);
    // Only on a new stored value; the fields are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  // A username saved from an earlier visit is looked up once, like a typed one.
  const onSavedUsername = useEffectEvent(() => {
    if (username) debouncedGetUser(username);
  });
  useEffect(() => onSavedUsername(), []);
  // Already listed on the place picked: they are only updating their socials
  // and interests, so the button says "Save" (everyone else: "Join").
  const submitLabel =
    knowUser && city && !isResolving && knowUser.cityId === city.id
      ? "Save"
      : "Join";

  const sortedSelectedSocials = Object.entries(
    selectedSocialsNamesToValue ?? {},
  ).sort(([nameA, vA], [nameB, vB]) =>
    nameA.toLowerCase() > nameB.toLowerCase() ? 1 : -1,
  ) as [Social["name"], string][];
  const sortedSelectedTags = selectedTags.sort();

  // What users paste into their HN "about" (the same text as the move panel's).
  const content = aboutLines(city, sortedSelectedSocials, selectedTags);
  const clipboardText = content.join("\n");

  return (
    <form action={formAction} className="flex max-w-xl flex-col gap-2">
      <PasteBlock onBlock={fillFromBlock} />
      {/* Two main inputs */}
      <div className="grid grid-cols-1 grid-rows-1">
        <Input
          key={usernameKey}
          className="border-[#99999a] [grid-area:1/1]"
          name="username"
          type="text"
          placeholder="HN username"
          defaultValue={username}
          onChange={(e) => {
            setUsername(e.target.value);
            debouncedGetUser(e.target.value);
          }}
        />
        {knowUser === undefined ? null : (
          <WelcomeBtn onClick={handleAutofill} />
        )}
      </div>
      <CitySelector
        key={city?.name}
        onSelect={handleCitySelect}
        initialValue={city?.name}
      />

      {/* Dropdowns */}
      <div className="flex gap-2">
        <SocialSelector
          socials={supportedSocials}
          selectedSocialsNames={sortedSelectedSocials.map(
            ([name, value]) => name,
          )}
          onSocialSelected={handleSocialChange}
          disabled={username === "" || city === undefined}
        />
        <TagSelector
          selectedTags={sortedSelectedTags}
          onTagSelected={handleTagChange}
          disabled={username === "" || city === undefined}
        />
      </div>

      {/* Tags selected with the dropdown above */}
      {sortedSelectedTags.length === 0 ? null : (
        <div className="flex flex-wrap gap-x-2 gap-y-1">
          {sortedSelectedTags.map((tag) => (
            <TagSelector.Tag key={tag} onClick={() => handleTagChange(tag)}>
              {tag}
            </TagSelector.Tag>
          ))}
        </div>
      )}

      {/*   
        Selected socials, with at.hn on the side at it is a special one
        whose value is already known without user input
      */}
      {selectedSocialsNamesToValue === undefined ||
      sortedSelectedSocials.length <= 0 ? null : (
        <div className="flex flex-col gap-2">
          {sortedSelectedSocials.map(([name, value]) => {
            const selectedSocial = supportedSocials.find(
              (s) => s.name === name,
            );
            if (selectedSocial === undefined) return null;

            return (
              <SocialSelector.Input
                key={selectedSocial.name}
                social={selectedSocial}
                onChange={(social, value) => {
                  selectedSocialsNamesToValue[social.name] = getSavedValue(
                    social.name,
                    value,
                  );
                  setSelectedSocialsNamesToValue({
                    ...selectedSocialsNamesToValue,
                  });
                }}
                onDelete={(social) => {
                  delete selectedSocialsNamesToValue[social.name];
                  setSelectedSocialsNamesToValue({
                    ...selectedSocialsNamesToValue,
                  });
                }}
                value={getBareValue(name, value)}
              />
            );
          })}
        </div>
      )}

      {/* Content to copy */}
      <p className="mt-8 md:max-w-[75%]">
        Fill out the form, paste the text below into your HN profile&apos;s
        &ldquo;about&rdquo;, then press &ldquo;{submitLabel}&rdquo;.
      </p>
      <div
        className={cn(
          "grid grid-cols-1 grid-rows-1 rounded-sm border border-[#aaaaa4e3] bg-[#e3e3dce3] px-2 py-1",
          (content.length === 0 || isResolving) &&
            "pointer-events-none opacity-50",
        )}
      >
        <div
          className="col-start-1 row-start-1 w-full"
          data-testid="generated-text"
        >
          {content.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
        <CopyToClipboardBtn
          text={clipboardText}
          className="col-start-1 row-start-1 place-self-end self-end fill-black p-1"
        />
      </div>

      {/* Buttons */}
      <div className="flex items-center justify-end gap-3">
        <Link
          className={cn(
            buttonVariants({ variant: "outline" }),
            username === "" && "pointer-events-none opacity-50",
            "border-[#e15b02] bg-transparent text-[#e15b02] hover:bg-transparent hover:text-[#e15b02]",
          )}
          href={`https://news.ycombinator.com/user?id=${username}`}
          target="_blank"
        >
          Open my HN account
        </Link>
        <SubmitButton
          className="bg-[#ff6602] hover:bg-[#e15b02]"
          disabled={
            isResolving ||
            username === "" ||
            city === undefined
          }
        >
          {submitLabel}
        </SubmitButton>
      </div>
      {formState && Object.keys(formState).length > 0 && (
        <div className="text-sm text-red-800 md:max-w-[75%]">
          {formState.message}
        </div>
      )}
    </form>
  );
}

function SignUpFormShell() {
  return (
    <form className="flex max-w-xl flex-col gap-2">
      {/* Two main inputs */}
      <Input
        name="username"
        type="text"
        placeholder="HN username"
        className="border-[#99999a]"
      />
      <Input
        name="location"
        type="text"
        placeholder="City, Country (Paris, France)"
        className="border-[#99999a]"
      />

      {/* Dropdowns */}
      <div className="flex gap-2">
        <SocialSelector
          socials={supportedSocials}
          selectedSocialsNames={[]}
          onSocialSelected={() => 42}
          disabled={true}
        />
        <TagSelector
          selectedTags={[]}
          onTagSelected={() => 42}
          disabled={true}
        />
      </div>

      {/* Content to copy */}
      <p className="mt-8 md:max-w-[75%]">
        Fill out the form, paste the text below into your HN profile&apos;s
        &ldquo;about&rdquo;, then press &ldquo;Join&rdquo;.
      </p>
      <div className="pointer-events-none grid grid-cols-1 grid-rows-1 rounded-sm border border-[#aaaaa4e3] bg-[#e3e3dce3] px-2 py-1 opacity-50">
        <div className="col-start-1 row-start-1 w-full"></div>
        <CopyToClipboardBtn
          text="42"
          className="col-start-1 row-start-1 place-self-end self-end fill-black p-1"
        />
      </div>

      {/* Buttons */}
      <div className="flex items-center justify-end gap-3">
        <Link
          className={cn(
            buttonVariants({ variant: "outline" }),
            "pointer-events-none border-[#e15b02] bg-transparent text-[#e15b02] opacity-50 hover:bg-transparent hover:text-[#e15b02]",
          )}
          href={`#`}
          target="_blank"
        >
          Open my HN account
        </Link>
        <SubmitButton
          className="bg-[#ff6602] hover:bg-[#e15b02]"
          disabled={true}
        >
          Join
        </SubmitButton>
      </div>
    </form>
  );
}

const WelcomeBtn = ({ onClick }: { onClick: () => any }) => {
  const [activeStep, setActiveStep] = useState<0 | 1 | undefined>(0);
  const steps = ["Welcome back!", "Click to autofill ➡️"];

  const sleep = (delay: number) =>
    new Promise((resolve) => setTimeout(resolve, delay));

  useEffect(() => {
    const animation = async () => {
      const one = await sleep(1500);
      setActiveStep(1);
      const two = await sleep(2000);
      setActiveStep(undefined);
      return [one, two];
    };
    animation();
  }, []);

  return (
    <div className="flex items-center self-center justify-self-end px-3 text-xl [grid-area:1/1]">
      {activeStep === undefined ? null : (
        <span
          className={cn(
            "mr-2 rounded-sm bg-gray-700 px-2 py-1 text-xs text-white opacity-100 transition-opacity slide-in-from-top-2",
          )}
        >
          {steps[activeStep]}
        </span>
      )}
      <button type="button" onClick={onClick}>
        👋
      </button>
    </div>
  );
};
