export interface WebBenchmarkEntry {
  id: string;
  expectedCropId: string;
  expectedDiseaseId: string;
  title: string;
  source: 'Wikimedia Commons';
  imageUrl: string;
}

export const VERIFIED_WEB_BENCHMARK_CORPUS: WebBenchmarkEntry[] = [
  {
    id: 'wb_rice_blb',
    expectedCropId: 'rice',
    expectedDiseaseId: 'bacterial_leaf_blight',
    title: 'Bacterial blight of rice',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b1/Bacterial_blight_of_rice.jpeg/960px-Bacterial_blight_of_rice.jpeg',
  },
  {
    id: 'wb_rice_healthy',
    expectedCropId: 'rice',
    expectedDiseaseId: 'healthy',
    title: 'Oryza sativa healthy leaves',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ae/Oryza_sativa_in_Kadavoor.jpg/960px-Oryza_sativa_in_Kadavoor.jpg',
  },
  {
    id: 'wb_tomato_early',
    expectedCropId: 'tomato',
    expectedDiseaseId: 'early_blight',
    title: 'Alternaria solani tomato leaf lesions',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/0/04/Alternaria_solani_-_leaf_lesions.jpg/960px-Alternaria_solani_-_leaf_lesions.jpg',
  },
  {
    id: 'wb_tomato_late',
    expectedCropId: 'tomato',
    expectedDiseaseId: 'late_blight',
    title: 'Tomato with Phytophthora infestans',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d9/Tomato_with_Phytophthora_infestans_%28late_blight%29.jpg/960px-Tomato_with_Phytophthora_infestans_%28late_blight%29.jpg',
  },
  {
    id: 'wb_potato_late',
    expectedCropId: 'potato',
    expectedDiseaseId: 'late_blight',
    title: 'Phytophthora infestans on potato leaf',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/14/Phytophthora_infestans_on_potato_leaf.jpg/960px-Phytophthora_infestans_on_potato_leaf.jpg',
  },
  {
    id: 'wb_maize_rust',
    expectedCropId: 'maize',
    expectedDiseaseId: 'common_rust',
    title: 'Puccinia sorghi on maize leaf',
    source: 'Wikimedia Commons',
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/5/5a/Puccinia_sorghi_Schwein._1538032.jpg',
  },
  {
    id: 'wb_wheat_stripe_rust',
    expectedCropId: 'wheat',
    expectedDiseaseId: 'yellow_stripe_rust',
    title: 'Stripe rust on wheat',
    source: 'Wikimedia Commons',
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/d/dd/Stripe_rust_on_wheat.jpg',
  },
  {
    id: 'wb_pumpkin_pm',
    expectedCropId: 'pumpkin',
    expectedDiseaseId: 'powdery_mildew',
    title: 'Powdery mildew on pumpkin leaves',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5d/Powdery_mildew_on_pumpkin_leaves_1.jpg/960px-Powdery_mildew_on_pumpkin_leaves_1.jpg',
  },
  {
    id: 'wb_banana_sigatoka',
    expectedCropId: 'banana',
    expectedDiseaseId: 'black_sigatoka',
    title: 'Banana black leaf streak (Black sigatoka)',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5d/Banana-_Black_leaf_streak_%28Black_sigatoka%29.jpg/960px-Banana-_Black_leaf_streak_%28Black_sigatoka%29.jpg',
  },
  {
    id: 'wb_papaya_ringspot',
    expectedCropId: 'papaya',
    expectedDiseaseId: 'ringspot_virus',
    title: 'Papaya ringspot leaf symptoms',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c7/Papaya_ringspot-_Leaf_symptoms.jpg/960px-Papaya_ringspot-_Leaf_symptoms.jpg',
  },
  {
    id: 'wb_bitter_gourd',
    expectedCropId: 'bitter_gourd',
    expectedDiseaseId: 'healthy',
    title: 'Momordica charantia leaf',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/27/Starr_020620-0070_Momordica_charantia.jpg/960px-Starr_020620-0070_Momordica_charantia.jpg',
  },
  {
    id: 'wb_bottle_gourd',
    expectedCropId: 'bottle_gourd',
    expectedDiseaseId: 'healthy',
    title: 'Lagenaria siceraria leaves',
    source: 'Wikimedia Commons',
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/4/48/Lagenaria_siceraria_-_6_leaves_plants_1.JPG',
  },
  {
    id: 'wb_eggplant',
    expectedCropId: 'eggplant',
    expectedDiseaseId: 'healthy',
    title: 'Solanum melongena leaf',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/17/Spine_along_the_venation_on_an_eggplant_leaf_%28Solanum_melongena_Linn.%29.JPG/960px-Spine_along_the_venation_on_an_eggplant_leaf_%28Solanum_melongena_Linn.%29.JPG',
  },
  {
    id: 'wb_radish',
    expectedCropId: 'radish',
    expectedDiseaseId: 'healthy',
    title: 'Raphanus sativus leaf',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/99/Raphanus_sativus_leaf.JPG/960px-Raphanus_sativus_leaf.JPG',
  },
  {
    id: 'wb_bean_rust',
    expectedCropId: 'bean',
    expectedDiseaseId: 'bean_rust',
    title: 'Uromyces appendiculatus bean rust',
    source: 'Wikimedia Commons',
    imageUrl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/2d/Uromyces_appendiculatus_var._appendiculatus_telia_at_Phaseolus_coccineus_%284%29_cropped.jpg/960px-Uromyces_appendiculatus_var._appendiculatus_telia_at_Phaseolus_coccineus_%284%29_cropped.jpg',
  },
];
