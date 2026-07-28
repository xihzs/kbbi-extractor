"use strict";

const fileSystem = require("fs");
const zlibCompression = require("zlib");
const pathUtilities = require("path");
const { streamXOR: applySalsa20StreamXor } = require("@stablelib/salsa20");

const dictionaryDataDirectory = pathUtilities.join(
  __dirname,
  "apk_extracted/assets/composeResources/kbbi6.composeapp.generated.resources/files/dictdata"
);

function generateDecryptionKeys() {
  const convertLargeIntegerToHexadecimalString = (numberToConvert) => {
    return BigInt.asUintN(64, numberToConvert).toString(16).padStart(16, "0");
  };

  const initialSeedValue = (BigInt(-449994578) << 31n) | BigInt(987654321);
  const seedHexadecimalString = convertLargeIntegerToHexadecimalString(initialSeedValue);

  const hashingSaltString = "android.text.SpannableStringBuilder";
  let accumulatedHashValue = 1n;
  for (let characterIndex = 0; characterIndex < hashingSaltString.length; characterIndex++) {
    accumulatedHashValue = BigInt.asIntN(
      64,
      accumulatedHashValue * 47n + BigInt(hashingSaltString.charCodeAt(characterIndex) ^ 777)
    );
  }
  const saltHashHexadecimalString = convertLargeIntegerToHexadecimalString(accumulatedHashValue);

  const finalKeyHexadecimal = "ffef8a8d11f535b73cd24fd31e" + seedHexadecimalString + saltHashHexadecimalString + "d4036e";
  const decryptionKeyBuffer = Buffer.from(finalKeyHexadecimal, "hex");
  const decryptionNonceBuffer = Buffer.from("fa1f5b7694c268fc", "hex");

  return { decryptionKeyBuffer, decryptionNonceBuffer };
}

const { decryptionKeyBuffer, decryptionNonceBuffer } = generateDecryptionKeys();

const argumentCountForCode = new Uint8Array(256);
const codesRequiringThreeArguments = [0, 1, 2, 3, 4, 5, 20, 21, 22, 23, 24, 25, 42, 50, 60, 61, 62, 63, 74];
const codesRequiringOneArgument = [10, 11, 12, 13, 14, 15, 30, 31, 32, 33, 255];

codesRequiringThreeArguments.forEach((specificActionCode) => {
  argumentCountForCode[specificActionCode] = 3;
});

codesRequiringOneArgument.forEach((specificActionCode) => {
  argumentCountForCode[specificActionCode] = 1;
});

argumentCountForCode[40] = 2;
argumentCountForCode[41] = 2;

class BinaryDataReader {
  constructor(dataBuffer, currentReadPosition = 0) {
    this.dataBuffer = dataBuffer;
    this.currentReadPosition = currentReadPosition;
  }

  readUnsignedEightBitInteger() {
    return this.dataBuffer[this.currentReadPosition++];
  }

  readVariableLengthInteger() {
    const currentByteValue = this.dataBuffer[this.currentReadPosition++];
    if (currentByteValue < 240) {
      return currentByteValue;
    }
    if (currentByteValue === 254) {
      return this.dataBuffer[this.currentReadPosition++];
    }
    if (currentByteValue === 253) {
      return this.dataBuffer[this.currentReadPosition++] | 256;
    }
    if (currentByteValue === 252) {
      return (this.dataBuffer[this.currentReadPosition++] << 8) | this.dataBuffer[this.currentReadPosition++];
    }
    if (currentByteValue === 251) {
      return (this.dataBuffer[this.currentReadPosition++] << 8) | 0x10000 | this.dataBuffer[this.currentReadPosition++];
    }
    if (currentByteValue === 250) {
      return (
        (this.dataBuffer[this.currentReadPosition++] << 16) |
        (this.dataBuffer[this.currentReadPosition++] << 8) |
        this.dataBuffer[this.currentReadPosition++]
      );
    }
    throw new Error(`Invalid varint starting byte: 0x${currentByteValue.toString(16)}`);
  }

  readStringOfLength(lengthOfString) {
    const decodedString = this.dataBuffer.toString("utf8", this.currentReadPosition, this.currentReadPosition + lengthOfString);
    this.currentReadPosition += lengthOfString;
    return decodedString;
  }
}

function decryptDictionaryFile(targetFilePath) {
  const encryptedFileContent = fileSystem.readFileSync(targetFilePath);
  const decryptedFileContent = new Uint8Array(encryptedFileContent.length);

  applySalsa20StreamXor(decryptionKeyBuffer, decryptionNonceBuffer, new Uint8Array(encryptedFileContent), decryptedFileContent);

  return zlibCompression.gunzipSync(Buffer.from(decryptedFileContent));
}

function readDictionaryWords(targetFilePath) {
  const fileReader = new BinaryDataReader(fileSystem.readFileSync(targetFilePath));
  const totalWordCount = fileReader.readVariableLengthInteger();
  const loadedWordsArray = new Array(totalWordCount);

  for (let currentWordIndex = 0; currentWordIndex < totalWordCount; currentWordIndex++) {
    const lengthOfString = fileReader.readUnsignedEightBitInteger();
    loadedWordsArray[currentWordIndex] = fileReader.readStringOfLength(lengthOfString);
  }

  return loadedWordsArray;
}

function readDictionaryOffsets(targetFilePath) {
  const fileReader = new BinaryDataReader(fileSystem.readFileSync(targetFilePath));
  const totalOffsetCount = fileReader.readVariableLengthInteger();
  const loadedOffsetsArray = new Int32Array(totalOffsetCount);

  let activeDictionaryFileIndex = -1;
  let activeReadPositionInFile = 0;

  for (let currentOffsetIndex = 0; currentOffsetIndex < totalOffsetCount; currentOffsetIndex++) {
    let currentOffsetDelta = fileReader.readVariableLengthInteger();

    if (currentOffsetDelta === 0xFFFF) {
      activeDictionaryFileIndex++;
      currentOffsetDelta = fileReader.readVariableLengthInteger();
      activeReadPositionInFile = 0;
    }

    loadedOffsetsArray[currentOffsetIndex] = (activeDictionaryFileIndex << 24) | activeReadPositionInFile;
    activeReadPositionInFile += currentOffsetDelta;
  }

  return loadedOffsetsArray;
}

const sectionNameByCode = {
  10: "varian",
  11: "dasar",
  12: "gabungan_kata",
  13: "turunan",
  14: "peribahasa",
  15: "kiasan"
};

const markerTextByCode = {
  30: "ki ",
  31: "kp ",
  32: "akr ",
  33: "ukp "
};

const actionHandlersForCodes = new Array(256);

for (let handlerInitializationIndex = 0; handlerInitializationIndex < 256; handlerInitializationIndex++) {
  actionHandlersForCodes[handlerInitializationIndex] = () => {};
}

actionHandlersForCodes[1] = actionHandlersForCodes[5] = (currentEntryState, parsedTextSegment) => { currentEntryState.lemmaList.push(parsedTextSegment); };
actionHandlersForCodes[2] = (currentEntryState, parsedTextSegment) => { currentEntryState.extractedDictionaryEntry.pelafalan = parsedTextSegment; };
actionHandlersForCodes[3] = (currentEntryState, parsedTextSegment) => {
  if (!currentEntryState.lemmaList.includes(parsedTextSegment)) {
    currentEntryState.lemmaList.push(parsedTextSegment);
  }
};
actionHandlersForCodes[4] = (currentEntryState, parsedTextSegment) => { currentEntryState.extractedDictionaryEntry.etimologi = parsedTextSegment; };
actionHandlersForCodes[0] = (currentEntryState, parsedTextSegment) => {
  if (currentEntryState.activeEntrySection === "makna") {
    currentEntryState.activeDefinitionText += parsedTextSegment;
  }
};
actionHandlersForCodes[20] = (currentEntryState, parsedTextSegment) => { currentEntryState.activeDefinitionText += `[${parsedTextSegment}] `; };
actionHandlersForCodes[21] = (currentEntryState, parsedTextSegment) => { currentEntryState.activeDefinitionText += `<${parsedTextSegment}> `; };
actionHandlersForCodes[22] = (currentEntryState, parsedTextSegment) => { currentEntryState.activeDefinitionText += `{${parsedTextSegment}} `; };

[23, 24, 42, 60, 61, 62, 63, 74].forEach((specificActionCode) => {
  actionHandlersForCodes[specificActionCode] = (currentEntryState, parsedTextSegment) => { currentEntryState.activeDefinitionText += parsedTextSegment; };
});

actionHandlersForCodes[25] = (currentEntryState, parsedTextSegment) => { currentEntryState.activeDefinitionText += `(${parsedTextSegment}) `; };

[30, 31, 32, 33].forEach((specificActionCode) => {
  actionHandlersForCodes[specificActionCode] = (currentEntryState, parsedTextSegment, triggeredActionCode) => { currentEntryState.activeDefinitionText += markerTextByCode[triggeredActionCode]; };
});

actionHandlersForCodes[50] = (currentEntryState, parsedTextSegment) => {
  if (!currentEntryState.extractedDictionaryEntry.contoh) {
    currentEntryState.extractedDictionaryEntry.contoh = [];
  }
  currentEntryState.extractedDictionaryEntry.contoh.push(parsedTextSegment);
};

actionHandlersForCodes[40] = actionHandlersForCodes[41] = (currentEntryState, parsedTextSegment) => {
  if (currentEntryState.activeEntrySection !== "makna") {
    if (!currentEntryState.extractedDictionaryEntry[currentEntryState.activeEntrySection]) {
      currentEntryState.extractedDictionaryEntry[currentEntryState.activeEntrySection] = [];
    }
    currentEntryState.extractedDictionaryEntry[currentEntryState.activeEntrySection].push(parsedTextSegment);
  } else {
    currentEntryState.activeDefinitionText += parsedTextSegment;
  }
};

[10, 11, 12, 13, 14, 15].forEach((specificActionCode) => {
  actionHandlersForCodes[specificActionCode] = (currentEntryState, parsedTextSegment, triggeredActionCode) => {
    currentEntryState.saveActiveDefinitionText();
    currentEntryState.activeEntrySection = sectionNameByCode[triggeredActionCode];
  };
});

actionHandlersForCodes[255] = (currentEntryState) => {
  currentEntryState.saveActiveDefinitionText();
};

function parseSingleDictionaryEntry(dataBuffer, byteOffsetInDictionaryFile, loadedWordsArray) {
  const entryDataReader = new BinaryDataReader(dataBuffer, byteOffsetInDictionaryFile);

  const currentEntryState = {
    extractedDictionaryEntry: {},
    lemmaList: [],
    definitionList: [],
    activeDefinitionText: "",
    activeEntrySection: "makna",
    saveActiveDefinitionText() {
      const trimmedDefinitionText = this.activeDefinitionText.trim();
      if (trimmedDefinitionText) {
        this.definitionList.push(trimmedDefinitionText);
      }
      this.activeDefinitionText = "";
    }
  };

  while (true) {
    const specificActionCode = entryDataReader.readUnsignedEightBitInteger();
    const requiredArgumentCount = argumentCountForCode[specificActionCode];

    if (!requiredArgumentCount) {
      break;
    }

    let extractedTextSegment = null;

    if (requiredArgumentCount === 3) {
      const stringByteLength = entryDataReader.readVariableLengthInteger();
      extractedTextSegment = entryDataReader.readStringOfLength(stringByteLength);
    } else if (requiredArgumentCount === 2) {
      const referencedWordIdentifier = entryDataReader.readVariableLengthInteger();
      if (referencedWordIdentifier > 0 && referencedWordIdentifier <= loadedWordsArray.length) {
        extractedTextSegment = loadedWordsArray[referencedWordIdentifier - 1];
      } else {
        extractedTextSegment = `#${referencedWordIdentifier}`;
      }
    }

    actionHandlersForCodes[specificActionCode](currentEntryState, extractedTextSegment, specificActionCode);

    if (specificActionCode === 255) {
      break;
    }
  }

  if (currentEntryState.lemmaList.length > 0) {
    currentEntryState.extractedDictionaryEntry.lema = currentEntryState.lemmaList;
  }
  if (currentEntryState.definitionList.length > 0) {
    currentEntryState.extractedDictionaryEntry.makna = currentEntryState.definitionList;
  }

  return currentEntryState.extractedDictionaryEntry;
}

function executeExtractionProcess() {
  const executionStartTime = performance.now();
  console.log("KBBI v6 Extractor\n");

  const dictionaryWordsFilePath = pathUtilities.join(dictionaryDataDirectory, "acu_nilai.txt");
  const loadedWordsArray = readDictionaryWords(dictionaryWordsFilePath);
  console.log(`Loaded ${loadedWordsArray.length} words.`);

  const dictionaryOffsetsFilePath = pathUtilities.join(dictionaryDataDirectory, "acu_offlens.txt");
  const loadedOffsetsArray = readDictionaryOffsets(dictionaryOffsetsFilePath);

  let highestDictionaryFileIndex = 0;
  for (let currentOffsetIndex = 0; currentOffsetIndex < loadedOffsetsArray.length; currentOffsetIndex++) {
    const currentDictionaryFileIndex = (loadedOffsetsArray[currentOffsetIndex] >> 24) & 0xFF;
    if (currentDictionaryFileIndex > highestDictionaryFileIndex) {
      highestDictionaryFileIndex = currentDictionaryFileIndex;
    }
  }

  const decryptedFileDescriptions = new Array(highestDictionaryFileIndex + 1);
  for (let fileIndexCounter = 0; fileIndexCounter <= highestDictionaryFileIndex; fileIndexCounter++) {
    const targetEncryptedFilePath = pathUtilities.join(dictionaryDataDirectory, `acu_desc_${fileIndexCounter}.s`);
    decryptedFileDescriptions[fileIndexCounter] = decryptDictionaryFile(targetEncryptedFilePath);
    process.stdout.write(`\rDecrypted file ${fileIndexCounter + 1} of ${highestDictionaryFileIndex + 1}`);
  }
  console.log();

  const finalExtractedEntriesList = new Array(loadedWordsArray.length);
  let totalParsingErrors = 0;

  for (let currentWordIndex = 0; currentWordIndex < loadedWordsArray.length; currentWordIndex++) {
    const compressedOffsetInformation = loadedOffsetsArray[currentWordIndex];
    const currentDictionaryFileIndex = (compressedOffsetInformation >> 24) & 0xFF;
    const byteOffsetInDictionaryFile = compressedOffsetInformation & 0xFFFFFF;

    try {
      const extractedDictionaryEntry = parseSingleDictionaryEntry(decryptedFileDescriptions[currentDictionaryFileIndex], byteOffsetInDictionaryFile, loadedWordsArray);
      finalExtractedEntriesList[currentWordIndex] = {
        kata: loadedWordsArray[currentWordIndex],
        ...extractedDictionaryEntry
      };
    } catch (parsingError) {
      finalExtractedEntriesList[currentWordIndex] = { kata: loadedWordsArray[currentWordIndex] };
      totalParsingErrors++;
    }
  }

  const finalOutputJsonFilePath = pathUtilities.join(__dirname, "kbbi_v6_data.json");
  fileSystem.writeFileSync(finalOutputJsonFilePath, JSON.stringify(finalExtractedEntriesList, null, 2));

  const executionEndTime = performance.now();
  const totalExecutionTimeInSeconds = ((executionEndTime - executionStartTime) / 1000).toFixed(2);
  const outputFileSizeInMegabytes = (fileSystem.statSync(finalOutputJsonFilePath).size / (1024 * 1024)).toFixed(1);

  console.log(`\nSuccessfully processed ${finalExtractedEntriesList.length} entries with ${totalParsingErrors} errors.`);
  console.log(`Saved output to ${finalOutputJsonFilePath} (${outputFileSizeInMegabytes} MB) in ${totalExecutionTimeInSeconds}s`);
}

executeExtractionProcess();
